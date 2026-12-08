param(
    [int]$Port = 8080,
    [switch]$NoBrowser,
    [switch]$SetupLanAccess
)

$ErrorActionPreference = 'Stop'

function Get-LanIPv4Addresses {
    $preferred = New-Object System.Collections.Generic.List[string]
    $fallback = New-Object System.Collections.Generic.List[string]

    $nics = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
    foreach ($nic in $nics) {
        if ($nic.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) {
            continue
        }
        if ($nic.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback -or
            $nic.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Tunnel) {
            continue
        }

        $desc = ($nic.Description + ' ' + $nic.Name).ToLowerInvariant()
        $isVirtual = ($desc -match 'virtual|hyper-v|vethernet|vmware|vbox|loopback|tailscale|wireguard|docker|wsl')

        $ipProps = $nic.GetIPProperties()
        foreach ($uni in $ipProps.UnicastAddresses) {
            if ($uni.Address.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
                continue
            }
            $ip = $uni.Address.IPAddressToString
            if ($ip.StartsWith('127.') -or $ip.StartsWith('169.254.')) {
                continue
            }
            if ($isVirtual) {
                if (-not $fallback.Contains($ip)) {
                    $fallback.Add($ip)
                }
            }
            else {
                if (-not $preferred.Contains($ip)) {
                    $preferred.Add($ip)
                }
            }
        }
    }

    if ($preferred.Count -gt 0) {
        return $preferred.ToArray()
    }
    return $fallback.ToArray()
}

function Get-MimeType {
    param([string]$FilePath)
    $ext = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()
    switch ($ext) {
        '.html'        { return 'text/html; charset=utf-8' }
        '.htm'         { return 'text/html; charset=utf-8' }
        '.css'         { return 'text/css; charset=utf-8' }
        '.js'          { return 'application/javascript; charset=utf-8' }
        '.mjs'         { return 'application/javascript; charset=utf-8' }
        '.json'        { return 'application/json; charset=utf-8' }
        '.webmanifest' { return 'application/manifest+json; charset=utf-8' }
        '.svg'         { return 'image/svg+xml' }
        '.png'         { return 'image/png' }
        '.jpg'         { return 'image/jpeg' }
        '.jpeg'        { return 'image/jpeg' }
        '.ico'         { return 'image/x-icon' }
        default        { return 'application/octet-stream' }
    }
}

function Ensure-LanAclAndFirewall {
    param([int]$TargetPort)
    $identity = "$env:USERDOMAIN\$env:USERNAME"
    Write-Host "Configuring Windows URL ACL and Private-network Firewall rule for port $TargetPort..." -ForegroundColor Cyan
    & netsh http add urlacl "url=http://+:$TargetPort/" "user=$identity" | Out-Null
    $ruleName = "Blur Photo Organizer HTTP $TargetPort"
    $existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
    if (-not $existing) {
        New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort $TargetPort -Profile Private -Action Allow | Out-Null
    }
    Write-Host "LAN URL ACL and Firewall rule configured." -ForegroundColor Green
}

if ($SetupLanAccess) {
    Ensure-LanAclAndFirewall -TargetPort $Port
    exit 0
}

$rootDir = [System.IO.Path]::GetFullPath($PSScriptRoot)
$rootDirWithSep = $rootDir.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
$lanIps = Get-LanIPv4Addresses

$listener = New-Object System.Net.HttpListener
$lanPrefix = "http://+:$Port/"
$localPrefix = "http://localhost:$Port/"
$lanListening = $false

try {
    $listener.Prefixes.Add($lanPrefix)
    $listener.Start()
    $lanListening = $true
}
catch {
    $listener.Close()
    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add($localPrefix)
    $listener.Start()
    $lanListening = $false
}

Write-Host ""
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "  Blur Dataset Companion - Local Wi-Fi Server" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "  Serving directory : $rootDir"
Write-Host "  Local PC URL      : http://localhost:$Port" -ForegroundColor Green

if ($lanListening) {
    if ($lanIps.Count -gt 0) {
        foreach ($ip in $lanIps) {
            Write-Host "  iPhone Safari URL : http://${ip}:$Port" -ForegroundColor Yellow
        }
    }
    else {
        Write-Host "  iPhone Safari URL : Connect PC to Wi-Fi and check ipconfig" -ForegroundColor Yellow
    }
}
else {
    Write-Host ""
    Write-Host "  [NOTICE] Windows blocked binding http://+:$Port/ without a 1-time URL ACL." -ForegroundColor Yellow
    Write-Host "  Running in localhost-only mode right now. To allow iPhone access over Wi-Fi," -ForegroundColor Yellow
    Write-Host "  open PowerShell as Administrator once and run:" -ForegroundColor Yellow
    Write-Host "    netsh http add urlacl url=http://+:$Port/ user=`"$env:USERDOMAIN\$env:USERNAME`"" -ForegroundColor White
    Write-Host "    New-NetFirewallRule -DisplayName `"Blur Photo Organizer HTTP $Port`" -Direction Inbound -Protocol TCP -LocalPort $Port -Profile Private -Action Allow" -ForegroundColor White
}

Write-Host ""
Write-Host "  Press Ctrl+C in this window to stop the server." -ForegroundColor Gray
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host ""

if (-not $NoBrowser) {
    try {
        Start-Process "http://localhost:$Port" | Out-Null
    }
    catch {
        # Ignore if browser launch is unavailable
    }
}

try {
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response

        try {
            $rawPath = $request.Url.AbsolutePath
            $decodedPath = [System.Uri]::UnescapeDataString($rawPath).TrimStart('/')
            if ([string]::IsNullOrWhiteSpace($decodedPath)) {
                $decodedPath = 'index.html'
            }

            $relativeNative = $decodedPath.Replace('/', [System.IO.Path]::DirectorySeparatorChar)
            $fullPath = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($rootDir, $relativeNative))

            if (-not $fullPath.StartsWith($rootDirWithSep, [System.StringComparison]::OrdinalIgnoreCase)) {
                $response.StatusCode = 403
                $msgBytes = [System.Text.Encoding]::UTF8.GetBytes('403 Forbidden')
                $response.OutputStream.Write($msgBytes, 0, $msgBytes.Length)
                $response.Close()
                continue
            }

            if ((Test-Path -LiteralPath $fullPath -PathType Container)) {
                $fullPath = [System.IO.Path]::Combine($fullPath, 'index.html')
            }

            if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
                $response.StatusCode = 404
                $msgBytes = [System.Text.Encoding]::UTF8.GetBytes('404 Not Found')
                $response.OutputStream.Write($msgBytes, 0, $msgBytes.Length)
                $response.Close()
                continue
            }

            $bytes = [System.IO.File]::ReadAllBytes($fullPath)
            $response.StatusCode = 200
            $response.ContentType = Get-MimeType -FilePath $fullPath
            $response.AddHeader('Cache-Control', 'no-cache')
            $response.ContentLength64 = $bytes.Length
            $response.OutputStream.Write($bytes, 0, $bytes.Length)
            $response.Close()
        }
        catch {
            try {
                $response.StatusCode = 500
                $response.Close()
            }
            catch {
                # Ignore socket write errors on aborted client requests
            }
        }
    }
}
finally {
    if ($listener.IsListening) {
        $listener.Stop()
    }
    $listener.Close()
}
