"""Append-only, hash-chained audit log (SQLite via SQLAlchemy).

Three record kinds share one chain: DECISION (preflight result with its full
input snapshot and policy config), APPROVAL (human operator action on a
decision) and EVENT (policy change, pause/resume, scenario load, injection,
mode switch). Each record stores sha256(prev_hash || canonical_json(payload)),
so any later modification of a stored row breaks verification
("immutable-style"; a determined DB admin could rewrite the whole chain, which
production would prevent with WORM storage or external anchoring).
"""
from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from sqlalchemy import Integer, String, Text, create_engine, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column
from sqlalchemy.pool import StaticPool

GENESIS = "0" * 64


class Base(DeclarativeBase):
    pass


class AuditRecord(Base):
    __tablename__ = "audit"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String(16), index=True)
    key: Mapped[Optional[str]] = mapped_column(String(128), unique=True, nullable=True)  # idempotency key
    ref_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    created_at: Mapped[str] = mapped_column(String(40))
    summary: Mapped[str] = mapped_column(String(512))
    payload: Mapped[str] = mapped_column(Text)
    prev_hash: Mapped[str] = mapped_column(String(64))
    record_hash: Mapped[str] = mapped_column(String(64))


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str)


def compute_hash(prev_hash: str, kind: str, key: Optional[str], ref_id: Optional[int], created_at: str,
                 summary: str, payload: str) -> str:
    h = hashlib.sha256()
    h.update(canonical([prev_hash, kind, key, ref_id, created_at, summary, payload]).encode())
    return h.hexdigest()


class AuditLog:
    def __init__(self, path: str | Path = "data/aegis_audit.db"):
        if str(path) == ":memory:":
            self.engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False},
                                        poolclass=StaticPool)
        else:
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            self.engine = create_engine(f"sqlite:///{Path(path).as_posix()}", connect_args={"check_same_thread": False})
        Base.metadata.create_all(self.engine)
        self._lock = threading.Lock()

    def _last_hash(self, s: Session) -> str:
        r = s.execute(select(AuditRecord.record_hash).order_by(AuditRecord.id.desc()).limit(1)).scalar()
        return r or GENESIS

    def append(self, kind: str, summary: str, payload: dict, key: Optional[str] = None,
               ref_id: Optional[int] = None) -> tuple[dict, bool]:
        """Append a record. Returns (record, created). Same ``key`` -> existing record (idempotent)."""
        with self._lock, Session(self.engine) as s:
            if key:
                existing = s.execute(select(AuditRecord).where(AuditRecord.key == key)).scalar_one_or_none()
                if existing:
                    return self._to_dict(existing), False
            prev = self._last_hash(s)
            created = datetime.now(timezone.utc).isoformat()
            body = canonical(payload)
            rec = AuditRecord(kind=kind, key=key, ref_id=ref_id, created_at=created, summary=summary[:512],
                              payload=body, prev_hash=prev,
                              record_hash=compute_hash(prev, kind, key, ref_id, created, summary[:512], body))
            s.add(rec)
            try:
                s.commit()
            except IntegrityError:
                s.rollback()
                existing = s.execute(select(AuditRecord).where(AuditRecord.key == key)).scalar_one()
                return self._to_dict(existing), False
            s.refresh(rec)
            return self._to_dict(rec), True

    def get(self, rid: int) -> Optional[dict]:
        with Session(self.engine) as s:
            r = s.get(AuditRecord, rid)
            return self._to_dict(r) if r else None

    def get_by_key(self, key: str) -> Optional[dict]:
        with Session(self.engine) as s:
            r = s.execute(select(AuditRecord).where(AuditRecord.key == key)).scalar_one_or_none()
            return self._to_dict(r) if r else None

    def list(self, kind: Optional[str] = None, limit: int = 100, ref_id: Optional[int] = None) -> list[dict]:
        with Session(self.engine) as s:
            q = select(AuditRecord).order_by(AuditRecord.id.desc()).limit(limit)
            if kind:
                q = q.where(AuditRecord.kind == kind)
            if ref_id is not None:
                q = q.where(AuditRecord.ref_id == ref_id)
            return [self._to_dict(r, with_payload=False) for r in s.execute(q).scalars()]

    def verify_chain(self) -> dict:
        with Session(self.engine) as s:
            prev = GENESIS
            n = 0
            for r in s.execute(select(AuditRecord).order_by(AuditRecord.id)).scalars():
                n += 1
                expect = compute_hash(prev, r.kind, r.key, r.ref_id, r.created_at, r.summary, r.payload)
                if r.prev_hash != prev or r.record_hash != expect:
                    return {"valid": False, "records": n, "broken_at": r.id}
                prev = r.record_hash
            return {"valid": True, "records": n, "head": prev}

    @staticmethod
    def _to_dict(r: AuditRecord, with_payload: bool = True) -> dict:
        d = {"id": r.id, "kind": r.kind, "key": r.key, "ref_id": r.ref_id, "created_at": r.created_at,
             "summary": r.summary, "prev_hash": r.prev_hash, "record_hash": r.record_hash}
        if with_payload:
            d["payload"] = json.loads(r.payload)
        return d
