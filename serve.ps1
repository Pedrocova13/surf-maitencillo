# Servidor local mínimo: sirve index.html en http://localhost:8765
$root = $PSScriptRoot
$l = [System.Net.HttpListener]::new()
$l.Prefixes.Add("http://localhost:8765/")
$l.Start()
Write-Host "Abanico Surf en http://localhost:8765"
while ($l.IsListening) {
  $c = $l.GetContext()
  $p = $c.Request.Url.AbsolutePath.TrimStart("/")
  if ($p -eq "") { $p = "index.html" }
  $f = Join-Path $root $p
  if ($p -eq "wx/metar") {
    # igual que el _redirects de Netlify: trae los datos de la estación de Concón
    try { $b = [Text.Encoding]::UTF8.GetBytes((New-Object Net.WebClient).DownloadString("https://aviationweather.gov/api/data/metar?ids=SCVM&format=json&hours=3")) }
    catch { $b = [Text.Encoding]::UTF8.GetBytes("[]") }
    $c.Response.ContentType = "application/json"
    $c.Response.OutputStream.Write($b, 0, $b.Length)
  } elseif (Test-Path $f -PathType Leaf) {
    $b = [IO.File]::ReadAllBytes($f)
    $types = @{ ".html" = "text/html; charset=utf-8"; ".js" = "text/javascript"; ".json" = "application/manifest+json"; ".png" = "image/png"; ".mp4" = "video/mp4" }
    $c.Response.ContentType = $types[[IO.Path]::GetExtension($f)]
    $c.Response.OutputStream.Write($b, 0, $b.Length)
  } else { $c.Response.StatusCode = 404 }
  $c.Response.Close()
}
