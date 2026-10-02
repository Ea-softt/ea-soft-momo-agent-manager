param([string]$SourcePath = (Join-Path $PSScriptRoot '..\resources\icon.png'))

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$resourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\android\app\src\main\res'))
$sourceImage = [Drawing.Image]::FromFile([IO.Path]::GetFullPath($SourcePath))
try {
    foreach ($density in @(
        @{ Name = 'mdpi'; Scale = 1 }, @{ Name = 'hdpi'; Scale = 1.5 },
        @{ Name = 'xhdpi'; Scale = 2 }, @{ Name = 'xxhdpi'; Scale = 3 },
        @{ Name = 'xxxhdpi'; Scale = 4 }
    )) {
        $targetDirectory = Join-Path $resourceRoot ('mipmap-' + $density.Name)
        [IO.Directory]::CreateDirectory($targetDirectory) | Out-Null
        foreach ($kind in @('ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground')) {
            $adaptive = $kind -eq 'ic_launcher_foreground'
            $round = $kind -eq 'ic_launcher_round'
            $canvasSize = [int](48 * $density.Scale)
            $artSize = $canvasSize
            if ($adaptive) {
                $canvasSize = [int](108 * $density.Scale)
                $artSize = [int](66 * $density.Scale)
            } elseif ($round) { $artSize = [int](44 * $density.Scale) }
            $bitmap = [Drawing.Bitmap]::new($canvasSize, $canvasSize, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            $circle = $null
            try {
                $graphics.Clear([Drawing.Color]::Transparent)
                $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
                $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                if ($round) {
                    $circle = [Drawing.Drawing2D.GraphicsPath]::new()
                    $circle.AddEllipse(0, 0, $canvasSize, $canvasSize)
                    $backgroundBrush = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#0D47A1'))
                    try { $graphics.FillPath($backgroundBrush, $circle) } finally { $backgroundBrush.Dispose() }
                    $graphics.SetClip($circle)
                }
                $offset = [int](($canvasSize - $artSize) / 2)
                $graphics.DrawImage($sourceImage, [Drawing.Rectangle]::new($offset, $offset, $artSize, $artSize))
                $bitmap.Save((Join-Path $targetDirectory ($kind + '.png')), [Drawing.Imaging.ImageFormat]::Png)
            } finally {
                if ($null -ne $circle) { $circle.Dispose() }
                $graphics.Dispose()
                $bitmap.Dispose()
            }
        }
    }
} finally { $sourceImage.Dispose() }
Write-Output 'Updated Android launcher icons in all five screen densities.'
