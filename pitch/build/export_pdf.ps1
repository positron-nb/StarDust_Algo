# Export pitch/DELTA_AEGIS_PITCH.pptx to PDF (and per-slide PNGs for QA) using Microsoft PowerPoint.
# Usage: powershell -ExecutionPolicy Bypass -File pitch\build\export_pdf.ps1
param(
  [string]$Pptx = (Resolve-Path "$PSScriptRoot\..\DELTA_AEGIS_PITCH.pptx").Path,
  [string]$PngDir = "$PSScriptRoot\render"
)
$pdf = [System.IO.Path]::ChangeExtension($Pptx, ".pdf")
$app = New-Object -ComObject PowerPoint.Application
try {
  # Open(FileName, ReadOnly, Untitled, WithWindow)
  $deck = $app.Presentations.Open($Pptx, -1, 0, 0)
  $deck.SaveAs($pdf, 32)  # 32 = ppSaveAsPDF
  New-Item -ItemType Directory -Force $PngDir | Out-Null
  Get-ChildItem $PngDir -Filter "slide-*.png" -ErrorAction SilentlyContinue | Remove-Item -Confirm:$false
  $i = 1
  foreach ($s in $deck.Slides) {
    $s.Export((Join-Path $PngDir ("slide-{0}.png" -f $i)), "PNG", 1920, 1080)
    $i++
  }
  $deck.Close()
  Write-Output "PDF: $pdf"
  Write-Output ("Slides: {0}" -f ($i - 1))
} finally {
  $app.Quit()
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) | Out-Null
}
