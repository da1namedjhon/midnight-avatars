# Midnight Avatars: from nothing to the running app, in one folder of the user, %USERPROFILE%\.midnight-avatars.
#
#   powershell -ExecutionPolicy Bypass -File setup\start-app.ps1        install what is missing, and start the app
#     -From <folder or zip>    install the app from there. Without it, the folder this script lies in is used as it is, unless OneDrive keeps it:
#                              it would upload every package, so the app is installed from that folder then
#     -Update                  put a newer app in the place of the installed one
#     -Remove                  delete again what all of this has brought, and avatars and memories only if they are not to stay
#     -NoStart                 install what is missing, and leave it at that
#     -Shortcut                also make an entry in the start menu
#     -Yes                     ask nothing: do what was asked for, and take the careful answer to everything else
#
# It can also be pasted, as `irm <address> | iex`. Then there is no file, there are no parameters, and `exit` would close the user's
# window. That is why everything is in one function, which the end of the file calls: a script that arrived by half does nothing.
#
# It needs no administrator, and writes neither to PATH nor to the registry. In a window with administrator rights it asks before it starts
# anything. Nothing it fetches is unpacked before its size and its SHA-256 are right, and a folder gets its name only once it is whole. So
# it can be broken off at any moment and started again. It deletes and replaces only what it knows for its own or the app's.
# Written for Windows PowerShell 5.1, which every Windows has. ASCII only, because that one takes a file without a mark for ANSI.

function Start-MidnightAvatars {
  param(
    [switch]$Update,
    [switch]$Remove,
    [string]$From,
    [switch]$NoStart,
    [switch]$Shortcut,
    [switch]$Yes,
    [switch]$Wait,            # after a failure, wait for Enter: the window of the start menu entry would be gone at once
    [string]$ValuesForTests   # a file with other values, see Read-TestValues
  )
  Set-StrictMode -Version 3
  $ErrorActionPreference = 'Stop'
  if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    Write-Host 'PowerShell is restricted on this PC, and cannot run this. Whoever looks after the PC can say more.'
    return
  }

  # What is fetched. The same as in fixed.json, for when this script was pasted and has no file beside it.
  $fixed = ConvertFrom-Json @'
{
  "node": {
    "version": "24.24.0",
    "url": "https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip",
    "bytes": 37858374,
    "sha256": "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"
  },
  "app": { "version": "", "url": "", "bytes": 0, "sha256": "" }
}
'@
  # Pauses before each new attempt to fetch something, and how long a server may be silent, in seconds.
  $pauses = 1, 2, 5, 10, 20
  $silentSeconds = 30
  # Room on the drive in MB: for Node, and for the packages while they are fetched and unpacked.
  $nodeRoom = 250
  $packagesRoom = 1500
  $startMenu = [Environment]::GetFolderPath('Programs')
  # Only in tests: the answers to the questions, one after the other.
  $answers = $null

  $data = Join-Path $env:USERPROFILE '.midnight-avatars'
  $downloads = "$data\downloads"
  $nodeFolder = "$data\node"
  $appFolder = "$data\app"
  # The app's own Linux, in which the avatars are drawn: its name in WSL, and where its disk lies (server/host/places.ts).
  $linuxName = 'MidnightAvatars'
  $linuxFolder = "$data\linux"
  # The program of WSL, which a PowerShell of 32 bits finds only under another name, where Windows notes the Linuxes and the version of WSL, and
  # how many seconds it may take to end a Linux and to remove one.
  $wsl = [pscustomobject]@{
    program = "$env:SystemRoot\$(if ([Environment]::Is64BitProcess) { 'System32' } else { 'Sysnative' })\wsl.exe"
    linuxes = 'HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss'
    package = 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Lxss\MSI'
    endSeconds = 60
    removeSeconds = 600
  }
  # Where OneDrive notes its accounts, each with the folder that it keeps.
  $oneDrive = 'HKCU\Software\Microsoft\OneDrive\Accounts'
  # In a folder of this script's own: the checksum of what it was made from. Without it a folder is somebody else's.
  $markName = 'made-from.txt'
  $shortcutName = 'Midnight Avatars.lnk'
  # What the app and this script put into the data folder, by its path from there. Whatever has another name is not theirs. Not in here are
  # the folders with a mark, the avatars, what the record of the app names, its Linux, and whisper-words.txt, which only the user writes.
  # What is fetched by half usually lies in downloads, but beside its place when that is on another drive (server/voice/model-fetch.ts).
  $part = '(downloads|(models|tools)(\\.+)?)\\[^\\]+\.(bin|json|onnx|zip)\.[0-9a-f]{8}\.part'
  $ownFiles = '^(' + (@(
    # server/host/places.ts and server/setup/places.ts
    '(settings|setup|fetched|face)\.json(\.new)?', '(running|voice-stats)\.json'
    # this script, server/setup/lock.ts and server/voice/model-fetch.ts
    'downloads\\(node|app)-\d+(\.\d+)*\.zip', 'downloads\\at-work\.lock', $part
    # what is fetched for the face by half, by the names in avatar-engine/files.json
    'downloads\\([^\\]+\.(gz|pkl|pth|py|whl)|LICENSE)\.[0-9a-f]{8}\.part'
    # server/talk/voice-agent.ts, claude-start.ts and temp-folders.ts, which usually takes the user's folder for temporary files, see Get-Left
    'talk\\(models|conversation|last-talk|folders)\.json(\.tmp)?', 'talk\\terminal-check\.json'
    '(talk\\terminal-check|(talk\\temp\\)?midnight-avatars-check)\\(trial-\d+|made)-[0-9a-f]{8}'
    # server/app/duck-build.ts
    'tools\\audio-duck\.exe(\.new)?'
  ) -join '|') + ')$'
  $ownFolders = '^(' + (@(
    "$part\.unpacked", 'downloads\\npm\\(_cacache|_logs)', '(talk\\temp\\)?midnight-avatars-worker-[0-9A-Za-z]{6}'
  ) -join '|') + ')$'
  $state = @{ lock = $null; isLineOpen = $false }

  function Say([string]$Text) {
    if ($state.isLineOpen) { Write-Host '' }
    $state.isLineOpen = $false
    Write-Host $Text
  }

  # One line that changes. Where the output goes into a file there is none.
  function Show-Progress([long]$Have, [long]$All) {
    if ([Console]::IsOutputRedirected) { return }
    Write-Host -NoNewline ("`r  {0:n0} of {1:n0} MB  " -f [Math]::Floor($Have / 1e6), [Math]::Ceiling($All / 1e6))
    $state.isLineOpen = $true
  }

  # Ask for a yes or a no. Every question comes through here.
  # Careful is the answer when nobody can be asked, and to Enter. Wanted: the user has started this for it, so -Yes means yes.
  function Read-Answer([string]$Question, [bool]$Careful, [switch]$Wanted) {
    if ($null -ne $answers) {
      if ($answers.Count -eq 0) { throw "No answer for: $Question" }
      $answer = [bool]$answers[0]
      $answers.RemoveAt(0)
      Say "$Question $answer"
      return $answer
    }
    if ($Yes) { return $Careful -or $Wanted }
    if ([Console]::IsInputRedirected) { return $Careful }
    $hint = if ($Careful) { '[Y/n]' } else { '[y/N]' }
    while ($true) {
      $said = "$(Read-Host "$Question $hint")".Trim()
      if ($said -eq '') { return $Careful }
      if ($said -match '^(y|yes)$') { return $true }
      if ($said -match '^(n|no)$') { return $false }
    }
  }

  # Other values, for the tests in tests/setup. They are taken only when the user folder is not the real one of this user, and when
  # everything comes from this PC (.test is an ending that no real address has), so nobody can install something else with them.
  function Read-TestValues([string]$Path) {
    $values = ConvertFrom-Json ([IO.File]::ReadAllText($Path))
    $isRealUser = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\') -eq [Environment]::GetFolderPath('UserProfile')
    $isElsewhere = @($values.node.url, $values.app.url) | Where-Object { $_ -ne '' -and $_ -notmatch '^http://(127\.0\.0\.1:\d+|[a-z]+\.test)/' }
    $isRealWsl = $values.wsl.program -notmatch '\\stand-in-for-wsl\.exe$' -or
      (@($values.wsl.linuxes, $values.wsl.package, $values.oneDrive) -notmatch '^HKCU\\Software\\midnight-avatars-check-').Count -gt 0
    if ($isRealUser -or $isElsewhere -or $isRealWsl) {
      throw 'These values are for tests only: with a user folder made for the test, addresses on this PC, and something that stands in for WSL and for the notes of OneDrive.'
    }
    $values
  }

  # What went wrong, without the words that PowerShell puts around it.
  function Get-Reason($Problem) { $Problem.Exception.GetBaseException().Message.Replace('\\?\', '') }

  # Do something that a virus scanner or the search index may be in the way of for a moment.
  function Invoke-Patiently([scriptblock]$Do) {
    for ($left = 25; ; $left -= 1) {
      try {
        & $Do
        return
      } catch {
        if ($left -eq 0) { throw }
        Start-Sleep -Milliseconds 200
      }
    }
  }

  # Only one window at a time may change the folder. Windows lets go of the file when this one ends, however it ends.
  function Enter-Setup {
    if ($null -ne $state.lock -or -not [IO.Directory]::Exists($data)) { return }
    # The types are written out because PowerShell cannot choose between two ways to make this one otherwise.
    $options = "$data\setup.lock", [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None, 1, [IO.FileOptions]::DeleteOnClose
    try {
      Invoke-Patiently { $state.lock = New-Object IO.FileStream $options }
    } catch {
      # 0x80070020: another program has it.
      if ($_.Exception.GetBaseException().HResult -ne -2147024864) { throw }
      throw "Another window is at work in $data. Wait until it has finished, and then start this again."
    }
  }
  function Exit-Setup {
    if ($null -ne $state.lock) { $state.lock.Dispose() }
    $state.lock = $null
  }

  function Test-Link([string]$Path) {
    try { [bool]([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) } catch { $false }
  }

  # Written like this, a path may be longer than 260 characters.
  function Get-LongPath([string]$Path) { if ($Path -match '^[a-z]:\\') { "\\?\$Path" } else { $Path } }

  # The names of what lies in a folder.
  function Get-Names([string]$Folder) { foreach ($path in [IO.Directory]::GetFileSystemEntries($Folder)) { [IO.Path]::GetFileName($path) } }

  # Delete a file, or a folder with everything in it. A link is deleted itself, and what it leads to stays.
  function Remove-Tree([string]$Path) {
    $Path = Get-LongPath $Path
    try { $attributes = [IO.File]::GetAttributes($Path) } catch { return }
    $isLink = $attributes -band [IO.FileAttributes]::ReparsePoint
    if (-not ($attributes -band [IO.FileAttributes]::Directory)) {
      if ($attributes -band [IO.FileAttributes]::ReadOnly -and -not $isLink) { [IO.File]::SetAttributes($Path, 'Normal') }
      Invoke-Patiently { [IO.File]::Delete($Path) }
      return
    }
    if (-not $isLink) {
      foreach ($child in [IO.Directory]::GetFileSystemEntries($Path)) { Remove-Tree $child }
    }
    Invoke-Patiently { [IO.Directory]::Delete($Path, $false) }
  }

  function Read-Mark([string]$Folder) {
    if ([IO.File]::Exists("$Folder\$markName")) { [IO.File]::ReadAllText("$Folder\$markName") } else { '' }
  }

  # Whether this script has made a folder. One that is a link is not its own, whatever is in it: somebody has chosen that place.
  function Test-Own([string]$Folder) { -not (Test-Link $Folder) -and (Read-Mark $Folder) -cmatch '^[0-9a-f]{64}$' }

  function Test-Empty([string]$Folder) {
    [IO.Directory]::Exists($Folder) -and -not (Test-Link $Folder) -and @(Get-Names $Folder).Count -eq 0
  }

  # Begin a folder of this script's own. The mark is the first thing in it, so that one that was broken off is known as well.
  function New-Own([string]$Folder, [string]$Mark) {
    Remove-Own $Folder
    [void][IO.Directory]::CreateDirectory($Folder)
    [IO.File]::WriteAllText("$Folder\$markName", $Mark)
  }

  # Delete a folder of this script's own with everything in it, and an empty one, which is nobody's. Every other one stays as it is.
  # First goes the file without which nobody takes the folder for whole, and last the mark. So when this is broken off, what is left is not
  # used, and is known the next time. This script lies in setup.
  function Remove-Own([string]$Folder) {
    if (Test-Own $Folder) {
      $first, $last = @('node.exe', 'package.json'), @('setup', $markName)
      $others = @(Get-Names $Folder | Where-Object { $_ -notin $first + $last })
      foreach ($name in $first + $others + $last) { Remove-Tree "$Folder\$name" }
    }
    if (Test-Empty $Folder) { Invoke-Patiently { [IO.Directory]::Delete($Folder, $false) } }
  }

  # Stop when something of somebody else lies where a folder of this script is to go.
  function Assert-Place([string]$Folder) {
    foreach ($place in $Folder, "$Folder.new", "$Folder.old") {
      $isThere = [IO.Directory]::Exists($place) -or [IO.File]::Exists($place)
      if ($isThere -and -not (Test-Own $place) -and -not (Test-Empty $place)) {
        throw "$place was not put there by this script, so it is not replaced. Move it somewhere else, and start this again."
      }
    }
  }

  # Put <folder>.new in the place of <folder>. When that fails, what was there stays.
  function Switch-Folder([string]$Folder) {
    $isReplaced = [IO.Directory]::Exists($Folder)
    if ($isReplaced) {
      Remove-Own "$Folder.old"
      try {
        Invoke-Patiently { [IO.Directory]::Move($Folder, "$Folder.old") }
      } catch {
        throw "Another program uses $Folder, so nothing was changed: end Midnight Avatars and all else that works in it, and try again in a minute."
      }
    }
    try {
      Invoke-Patiently { [IO.Directory]::Move("$Folder.new", $Folder) }
    } catch {
      if ($isReplaced) { Invoke-Patiently { [IO.Directory]::Move("$Folder.old", $Folder) } }
      throw
    }
    # A rest of it does no harm, and goes with the next start.
    try { Remove-Own "$Folder.old" } catch { }
  }

  # Tidy up after a run that was broken off. Between the two moves of Switch-Folder, the old one gets its name back.
  function Restore-Folder([string]$Folder) {
    if ((Test-Own "$Folder.old") -and -not [IO.Directory]::Exists($Folder)) {
      Invoke-Patiently { [IO.Directory]::Move("$Folder.old", $Folder) }
    }
    try { foreach ($rest in "$Folder.old", "$Folder.new") { Remove-Own $rest } } catch { }
  }

  # The SHA-256 of bytes or of a stream, and that of a file.
  function Get-Sum($Content) {
    $sha = New-Object Security.Cryptography.SHA256CryptoServiceProvider
    try { [BitConverter]::ToString($sha.ComputeHash($Content)).Replace('-', '').ToLowerInvariant() } finally { $sha.Dispose() }
  }
  function Get-Checksum([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    try { Get-Sum $stream } finally { $stream.Dispose() }
  }

  function Get-Size([string]$Path) { if ([IO.File]::Exists($Path)) { (New-Object IO.FileInfo $Path).Length } else { 0 } }

  # Whether the drive has room, before anything is fetched.
  function Assert-Room([int]$Megabytes) {
    $place = $data
    $folder = Get-Item -LiteralPath $data -Force
    if ($folder.LinkType) { $place = @($folder.Target)[0] }
    if ($place -notmatch '^[a-z]:\\') { return }
    $free = [Math]::Floor((New-Object IO.DriveInfo $place.Substring(0, 1)).AvailableFreeSpace / 1e6)
    if ($free -lt $Megabytes) { throw "The drive of $data has $free MB free, and $Megabytes MB are needed. Make room and start this again." }
  }

  # The proxy that is set in Windows, with the user's own sign-in to it.
  function Get-Proxy {
    $proxy = [Net.WebRequest]::DefaultWebProxy
    if ($null -ne $proxy) { $proxy.Credentials = [Net.CredentialCache]::DefaultCredentials }
    $proxy
  }

  # Fetch a file, or the rest of it. Gives back why it broke off, or nothing, and throws when another attempt would not help.
  function Receive-File($File, [string]$Path) {
    $server = ([Uri]$File.url).Host
    $have = Get-Size $Path
    $request = [Net.WebRequest]::Create($File.url)
    $request.UserAgent = 'midnight-avatars-setup'
    $request.Timeout = $silentSeconds * 1000
    $request.ReadWriteTimeout = $silentSeconds * 1000
    $request.Proxy = Get-Proxy
    if ($have -gt 0) { $request.AddRange([long]$have) }
    $target = $null
    try {
      try {
        $response = $request.GetResponse()
      } catch {
        $problem = $_.Exception.GetBaseException()
        if ($problem -isnot [Net.WebException] -or $null -eq $problem.Response) { return Get-Reason $_ }
        $status = [int]$problem.Response.StatusCode
        if ($status -ge 500 -or $status -in 408, 429) { return "$server answered $status" }
        throw "$server answered $status, so this cannot be fetched: $($File.url)"
      }
      if ([int]$response.StatusCode -ne 206) {
        # It does not give parts, so from the beginning.
        $have = 0
      } elseif (-not "$($response.Headers['Content-Range'])".StartsWith("bytes $have-")) {
        throw "$server sent another part than the one asked for."
      }
      $target = New-Object IO.FileStream $Path, 'OpenOrCreate', 'Write', 'Read'
      $target.SetLength($have)
      $target.Position = $have
      $source = $response.GetResponseStream()
      $buffer = New-Object byte[] 262144
      $shown = [Diagnostics.Stopwatch]::StartNew()
      # Ends also when there is more than there should be, which Get-File sees.
      while ($have -le $File.bytes -and ($count = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $target.Write($buffer, 0, $count)
        $have += $count
        if ($shown.ElapsedMilliseconds -gt 200) {
          Show-Progress $have $File.bytes
          $shown.Restart()
        }
      }
    } catch [Net.WebException], [IO.IOException] {
      return Get-Reason $_
    } finally {
      if ($null -ne $target) { $target.Dispose() }
      $request.Abort()
    }
  }

  # Fetch a file, however often it breaks off, until it is the one that is expected.
  function Get-File([string]$What, $File, [string]$Path) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
    if ((Get-Size $Path) -lt $File.bytes) { Say "Fetching $What, $([Math]::Ceiling($File.bytes / 1e6)) MB, from $(([Uri]$File.url).Host)." }
    $isWrong = $false
    $attempt = 0
    while ($true) {
      $reason = if ((Get-Size $Path) -lt $File.bytes) { Receive-File $File $Path }
      $have = Get-Size $Path
      if ($have -ge $File.bytes) {
        Show-Progress $have $File.bytes
        if ($have -eq $File.bytes -and (Get-Checksum $Path) -eq $File.sha256) { return }
        [IO.File]::Delete($Path)
        # The first time, what was left of an earlier day may have been to blame.
        if ($isWrong) { throw "What came for $What is not the file that was expected. It was thrown away, and nothing of it was used." }
        $isWrong = $true
        continue
      }
      if (-not $reason) { $reason = 'The server hung up.' }
      if ($attempt -ge $pauses.Count) { throw "$What could not be fetched. $reason What has come stays, and the next start goes on from there." }
      Say "Broken off after $([Math]::Floor($have / 1e6)) MB. $reason Going on in $($pauses[$attempt]) s."
      Start-Sleep -Milliseconds ([int]($pauses[$attempt] * 1000))
      $attempt += 1
    }
  }

  # Unpack an archive into a new folder with a mark. The one folder that everything in it lies in, if there is one, is left out. Nothing is
  # written when a single name in it would lead out of the new folder.
  function Expand-Zip([string]$Zip, [string]$Folder, [string]$Mark) {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
      $names = @($archive.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
      if ($names.Count -eq 0) { throw 'The archive is empty.' }
      $top = $names[0].Split('/')[0] + '/'
      foreach ($name in $names) { if (-not $name.StartsWith($top, 'Ordinal')) { $top = '' } }
      $root = [IO.Path]::GetFullPath($Folder) + '\'
      $targets = @(foreach ($name in $names) {
        $target = ''
        # Windows drops dots and spaces at the end of a name, so '.. ' is '..' as well.
        if ($name -notmatch '^/|:|[. ](/|$)') { try { $target = [IO.Path]::GetFullPath($root + $name.Substring($top.Length)) } catch { } }
        if (-not $target.StartsWith($root, 'OrdinalIgnoreCase')) { throw "Nothing was unpacked, because a name in the archive could lead out of its folder: $name" }
        $target
      })
      New-Own $Folder $Mark
      for ($at = 0; $at -lt $names.Count; $at += 1) {
        # The mark of an installed copy that somebody has packed.
        if ($targets[$at] -eq "$root$markName") { continue }
        if ($targets[$at].EndsWith('\')) {
          [void][IO.Directory]::CreateDirectory($targets[$at])
        } else {
          [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($targets[$at]))
          [IO.Compression.ZipFileExtensions]::ExtractToFile($archive.Entries[$at], $targets[$at], $false)
        }
      }
    } finally {
      $archive.Dispose()
    }
  }

  # What there is of the app in a folder, each with its path from there: without what git and earlier runs have put there, and without links. What
  # OneDrive keeps has the attribute of a link as well, but is a file or a folder like any other.
  function Get-AppParts([string]$Source) {
    $left = New-Object 'Collections.Generic.Stack[string]'
    $left.Push('')
    while ($left.Count -gt 0) {
      $inside = $left.Pop()
      foreach ($entry in (New-Object IO.DirectoryInfo "$Source$inside").GetFileSystemInfos()) {
        if ($entry.Name -eq '__pycache__' -or ($inside -eq '' -and $entry.Name -in '.git', 'node_modules', 'dist', $markName)) { continue }
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint -and (Get-Item -LiteralPath $entry.FullName -Force).LinkType) { continue }
        $isFile = $entry -is [IO.FileInfo]
        [pscustomobject]@{ path = "$inside\$($entry.Name)"; entry = $entry; isFile = $isFile; bytes = $(if ($isFile) { $entry.Length } else { 0 }) }
        if (-not $isFile) { $left.Push("$inside\$($entry.Name)") }
      }
    }
  }

  # By what a copy of the app is known: the path, the size and the time of each of its files, and the checksum of its package.json, which has the
  # version. That alone says too little, because it stays the same between two releases. The rest is not read, because that would fetch at every
  # start what OneDrive has only in the cloud. A zip from GitHub gives every file the time of the last change to the app, so a newer one has other
  # times. They count in whole seconds, because a cloud may keep no more.
  function Get-AppLines($Parts) {
    foreach ($part in $Parts) {
      if ($part.isFile) { "$($part.path)|$($part.bytes)|$(([DateTimeOffset]$part.entry.LastWriteTimeUtc).ToUnixTimeSeconds())" }
      if ($part.path -eq '\package.json') { Get-Checksum $part.entry.FullName }
    }
  }
  # The same as one checksum, for the mark.
  function Get-AppMark([string[]]$Lines) {
    [Array]::Sort($Lines, [StringComparer]::Ordinal)
    Get-Sum ([Text.Encoding]::UTF8.GetBytes($Lines -join "`n"))
  }

  # Copy the app from a folder.
  function Copy-App([string]$Source, [string]$Folder) {
    $parts = @(Get-AppParts $Source)
    $all = ($parts | Measure-Object bytes -Sum).Sum
    # The packages come next.
    Assert-Room ([Math]::Ceiling($all / 1e6) + $packagesRoom)
    New-Own $Folder (Get-AppMark (Get-AppLines $parts))
    $have = 0
    foreach ($part in $parts) {
      if (-not $part.isFile) {
        [void][IO.Directory]::CreateDirectory("$Folder$($part.path)")
        continue
      }
      try {
        [void]$part.entry.CopyTo("$Folder$($part.path)")
      } catch {
        # 0x400000: only the cloud has it, and Windows fetches it when it is read.
        $more = if ([int]$part.entry.Attributes -band 0x400000) { ' It is only in the cloud: see that OneDrive runs and that the PC is online, and start this again.' }
        throw "$($part.entry.FullName) could not be copied. $((Get-Reason $_).Trim())$more"
      }
      $have += $part.bytes
      Show-Progress $have $all
    }
  }

  # What the package.json of a folder says, or nothing when the app is not in it.
  function Read-App([string]$Folder) {
    foreach ($name in 'server\app\main.ts', 'package-lock.json', 'package.json') { if (-not [IO.File]::Exists("$Folder\$name")) { return } }
    try { ConvertFrom-Json ([IO.File]::ReadAllText("$Folder\package.json")) | Where-Object { $_.name -eq 'midnight-avatars' } } catch { }
  }

  # Whether the version that can be fetched is newer than the installed one.
  function Test-Newer {
    try { $fixed.app.url -ne '' -and [version]$fixed.app.version -gt [version](Read-App $appFolder).version } catch { $false }
  }

  # Whether the app in a folder is older than the installed one: by its version, and when that says nothing by the time of its package.json.
  function Test-Older([string]$Folder) {
    try { $new, $old = [version](Read-App $Folder).version, [version](Read-App $appFolder).version } catch { $new = $old = $null }
    if ($new -ne $old) { return $new -lt $old }
    [IO.File]::GetLastWriteTimeUtc("$Folder\package.json").AddSeconds(2) -lt [IO.File]::GetLastWriteTimeUtc("$appFolder\package.json")
  }

  # Whether a folder lies in one that OneDrive keeps, by what that notes of itself. What cannot be read or makes no sense counts as no.
  function Test-OneDrive([string]$Folder) {
    $Folder = [IO.Path]::GetFullPath($Folder).TrimEnd('\') + '\'
    $places = @(
      $env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial
      try {
        $accounts = Open-Key $oneDrive
        foreach ($name in $accounts.GetSubKeyNames()) { try { $accounts.OpenSubKey($name).GetValue('UserFolder') } catch { } }
      } catch { }
    )
    foreach ($place in $places) {
      # Not one that begins where this window is, and below not a whole drive.
      if ($place -isnot [string] -or $place -notmatch '^([a-z]:|\\)[\\/]') { continue }
      try { $whole = [IO.Path]::GetFullPath($place).TrimEnd('\') } catch { continue }
      if ($whole.Length -gt 2 -and $Folder.StartsWith("$whole\", 'OrdinalIgnoreCase')) { return $true }
    }
    $false
  }

  # Whether the app runs, or something else that was started from the data folder, such as an npm whose window is gone.
  function Test-Running {
    $mine = Get-Process -Name node, whisper-server, audio-duck -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -and $_.Path.StartsWith("$data\", 'OrdinalIgnoreCase') }
    if ($mine) { return $true }
    # Its setup on a command line may run with another Node. While that fetches or installs, nobody else can open this file, see
    # server/setup/lock.ts.
    try {
      [IO.File]::Open("$downloads\at-work.lock", 'Open', 'Read', 'ReadWrite, Delete').Dispose()
    } catch {
      # 0x80070020: another program has it.
      if ($_.Exception.GetBaseException().HResult -eq -2147024864) { return $true }
    }
    # It may run with another Node. Its file stays when it was killed, so it is asked whether it is there.
    try {
      $port = [int](ConvertFrom-Json ([IO.File]::ReadAllText("$data\running.json"))).port
      # That is all it tells without the key of its page, and only to a question that is new.
      $request = [Net.WebRequest]::Create("http://127.0.0.1:$port/app/status?ask=$([Guid]::NewGuid().ToString('N'))")
      $request.Proxy = $null
      $request.Timeout = 3000
      $request.ReadWriteTimeout = 3000
      $response = $request.GetResponse()
      try { $status = ConvertFrom-Json (New-Object IO.StreamReader $response.GetResponseStream()).ReadToEnd() } finally { $response.Close() }
      return $status.app -eq 'midnight-avatars'
    } catch {
      return $false
    }
  }

  function Assert-NotRunning {
    if (Test-Running) { throw 'Midnight Avatars is running. End it first, by closing its window or with Ctrl+C in it, and then start this again.' }
  }

  # Run something with the Node of the app, in this window.
  function Invoke-Node([string]$Folder, [string[]]$Arguments) {
    # In some windows PowerShell takes what a program writes to its error stream for a fault of its own.
    $ErrorActionPreference = 'Continue'
    Push-Location -LiteralPath $Folder
    try { & "$nodeFolder\node.exe" $Arguments } finally { Pop-Location }
  }

  # Node, in a fixed version and for this app alone. Another one on this PC is neither used nor changed.
  function Install-Node {
    if ([IO.File]::Exists("$nodeFolder\node.exe") -and (Read-Mark $nodeFolder) -eq $fixed.node.sha256) { return }
    Assert-NotRunning
    Assert-Place $nodeFolder
    Assert-Room $nodeRoom
    $zip = "$downloads\node-$($fixed.node.version).zip"
    Get-File "Node $($fixed.node.version)" $fixed.node $zip
    Say 'Unpacking Node.'
    Expand-Zip $zip "$nodeFolder.new" $fixed.node.sha256
    Switch-Folder $nodeFolder
    [IO.File]::Delete($zip)
  }

  # Put the app beside its place, as app.new.
  function Expand-App([string]$Source) {
    $new = "$appFolder.new"
    Assert-Place $appFolder
    if ($Source -eq '') {
      $zip = "$downloads\app-$($fixed.app.version).zip"
      Get-File "Midnight Avatars $($fixed.app.version)" $fixed.app $zip
      Expand-Zip $zip $new $fixed.app.sha256
      [IO.File]::Delete($zip)
    } elseif ([IO.File]::Exists($Source)) {
      Say "Unpacking $Source."
      Expand-Zip $Source $new (Get-Checksum $Source)
    } else {
      Say "Copying the app from $Source. This can take some minutes."
      Copy-App $Source $new
    }
    if (-not (Read-App $new)) { throw 'What was unpacked is not Midnight Avatars.' }
  }

  # The packages of the app, by its lock file, without running a script of any of them. The mark lies in node_modules, which npm
  # empties before it begins, so it is there only when everything else is.
  function Install-Packages([string]$Folder) {
    if (Test-Link "$Folder\node_modules") {
      throw "$Folder\node_modules is a link, and npm would empty the folder that it leads to. Rename the link or move it away, and start this again."
    }
    $checksum = Get-Checksum "$Folder\package-lock.json"
    if ((Read-Mark "$Folder\node_modules") -eq $checksum) { return }
    Assert-NotRunning
    Assert-Room $packagesRoom
    Remove-Tree "$Folder\node_modules\$markName"
    Say 'Installing the packages of the app. This can take some minutes.'
    # npm would leave a cache of compiled code in the folder for temporary files.
    $cacheBefore = $env:NODE_DISABLE_COMPILE_CACHE
    $env:NODE_DISABLE_COMPILE_CACHE = '1'
    # It does not look at the proxy that is set in Windows.
    $proxyBefore = $env:HTTPS_PROXY
    $proxy = Get-Proxy
    $registry = [Uri]'https://registry.npmjs.org/'
    if (-not $proxyBefore -and $null -ne $proxy -and -not $proxy.IsBypassed($registry)) { $env:HTTPS_PROXY = $proxy.GetProxy($registry).AbsoluteUri }
    try {
      Invoke-Node $Folder "$nodeFolder\node_modules\npm\bin\npm-cli.js", 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', "--cache=$downloads\npm"
    } finally {
      $env:HTTPS_PROXY = $proxyBefore
      $env:NODE_DISABLE_COMPILE_CACHE = $cacheBefore
    }
    if ($LASTEXITCODE -ne 0) { throw 'The packages could not be installed. npm says above why. Start this again to go on.' }
    [void][IO.Directory]::CreateDirectory("$Folder\node_modules")
    [IO.File]::WriteAllText("$Folder\node_modules\$markName", $checksum)
    # What npm fetched has done its work. A rest of it does no harm.
    try { [void](Clear-Own 'downloads\npm') } catch { }
  }

  function Get-Shortcut { (New-Object -ComObject Shell.Application).NameSpace($startMenu).ParseName($shortcutName).GetLink }

  # What the entry for a folder gives to PowerShell.
  function Get-EntryArguments([string]$Folder) { "-NoProfile -ExecutionPolicy Bypass -File `"$Folder\setup\start-app.ps1`" -Wait" }

  # Whether the entry in the start menu is there, and is one of these, or the one for this folder.
  function Test-Shortcut([string]$Folder) {
    if (-not $startMenu -or -not [IO.File]::Exists("$startMenu\$shortcutName")) { return $false }
    try { $arguments = (Get-Shortcut).Arguments } catch { return $false }
    if ($Folder) { $arguments -eq (Get-EntryArguments $Folder) } else { $arguments -like '*\setup\start-app.ps1" -Wait' }
  }

  # An entry in the start menu that does the same as starting this script by hand.
  function Add-Shortcut([string]$Folder) {
    if (-not $startMenu) { throw 'Windows does not say where the start menu is, so no entry was made.' }
    $arguments = Get-EntryArguments $Folder
    [void][IO.Directory]::CreateDirectory($startMenu)
    # An empty file that Windows then fills: the usual way to make one fails with letters that are not of the PC's own language.
    [IO.File]::WriteAllBytes("$startMenu\$shortcutName", [byte[]]@())
    $link = Get-Shortcut
    $link.Path = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $link.Arguments = $arguments
    $link.WorkingDirectory = $env:USERPROFILE
    $link.Save()
    # Windows cuts off what is too long, and says nothing.
    if ((Get-Shortcut).Arguments -ne $arguments) {
      [IO.File]::Delete("$startMenu\$shortcutName")
      Say "The path of $Folder is too long for an entry in the start menu, so none was made."
      return
    }
    Say 'It is in the start menu now, as Midnight Avatars.'
  }

  # Put a newer app in the place of the installed one, which stays until the new one is complete.
  function Update-App([string]$Source) {
    Assert-NotRunning
    Install-Node
    Expand-App $Source
    Install-Packages "$appFolder.new"
    Assert-NotRunning
    Switch-Folder $appFolder
    Say "Version $((Read-App $appFolder).version) is in place. Your settings, avatars and memories were not touched."
  }

  # See to it that the installed app is the one in a folder that OneDrive keeps, which was started. That was not said to be an update, so it asks before
  # an older one comes, and before something goes that was not there when it was installed.
  function Update-FromOneDrive([string]$Source) {
    if (-not (Test-Own $appFolder)) {
      Say "The app in $appFolder was not put there by this script, so it is not replaced, and that one is started."
      return
    }
    $mark = Read-Mark $appFolder
    $new = @(Get-AppLines (Get-AppParts $Source))
    if ((Get-AppMark $new) -eq $mark) { return }
    # Somebody may have begun to delete the folder there. What is left of it brings nothing new.
    $installed = @(Get-AppLines (Get-AppParts $appFolder))
    if (-not ($new | Where-Object { $_ -cnotin $installed })) { return }
    $but = if (Test-Older $Source) {
      'is older than the installed one'
    } elseif ((Get-AppMark $installed) -ne $mark) {
      'is another one than the installed one, and something in that one was changed or added since'
    }
    if ($but) {
      $question = "The copy in $Source $but. When it takes its place, the folder $appFolder goes with everything in it. Put it there?"
      if (-not (Read-Answer $question $false)) { return }
    } else {
      Say 'This copy is another one than the installed one, and takes its place.'
    }
    Update-App $Source
  }

  # The record the app keeps of what it has fetched into models and tools, and for the face into downloads (server/setup/record.ts). People may
  # put a Whisper or a model of their own there, so only what it names is deleted, and only as long as the checksum is the same. Nothing when
  # there is none, or it makes no sense. One that another program holds is a fault: it would be gone afterwards, and with it what is known about
  # these files.
  function Read-Record {
    if (-not [IO.File]::Exists("$data\fetched.json")) { return }
    $text = Invoke-Patiently { [IO.File]::ReadAllText("$data\fetched.json") }
    try {
      $files = (ConvertFrom-Json $text).files
      if ($files -is [array]) { @{ files = $files } }
    } catch { }
  }

  # Where a file of downloads, models or tools lies. Nothing when it is not there, and for a path that leads out of these three or through a
  # link: the record is only a file, and somebody else may have written into it.
  function Find-Fetched($Path) {
    if ($Path -isnot [string] -or $Path -notmatch '^(downloads|models|tools)[\\/]' -or $Path -match ':|[. ]([\\/]|$)') { return }
    $whole = $data
    foreach ($name in $Path -split '[\\/]') {
      $whole += "\$name"
      try { if ([IO.File]::GetAttributes($whole) -band [IO.FileAttributes]::ReparsePoint) { return } } catch { return }
    }
    if ([IO.File]::Exists($whole)) { $whole }
  }

  # Delete what the record names and is still the same file.
  function Remove-Fetched($Record) {
    foreach ($file in $Record.files) {
      try {
        $path = Find-Fetched $file.path
        $isOurs = $path -and (Get-Size $path) -eq $file.bytes -and $file.sha256 -is [string]
      } catch {
        continue
      }
      # Another model can have the same size. One that another program holds is a fault, as it is when it is to be deleted.
      if ($isOurs -and (Invoke-Patiently { Get-Checksum $path }) -eq $file.sha256) { Remove-Tree $path }
    }
  }

  # Delete at a place in the data folder, or in another one, what is the app's by its name, and folders that are empty then, and give back
  # the names of what stays. Links are not entered, and stay.
  function Clear-Own([string]$Inside, [string]$Root = $data) {
    $path = Get-LongPath "$Root\$Inside"
    try { $attributes = [IO.File]::GetAttributes($path) } catch { return }
    if ($attributes -band [IO.FileAttributes]::ReparsePoint) { return $Inside }
    $isFolder = $attributes -band [IO.FileAttributes]::Directory
    if ($Inside -cmatch $(if ($isFolder) { $ownFolders } else { $ownFiles })) {
      Remove-Tree $path
      return
    }
    if (-not $isFolder) { return $Inside }
    $stays = @(foreach ($name in Get-Names $path) { Clear-Own "$Inside\$name" $Root })
    if ($stays.Count -eq 0) { Invoke-Patiently { [IO.Directory]::Delete($path, $false) } }
    $stays
  }

  # The folders that a talk has left where temporary files go, when the app was killed. As in server/talk/temp-folders.ts, that place counts
  # only when it lies in the user's own folder, and here also only when no link is on the way to it.
  function Get-Left {
    try {
      # Node looks at these two, in this order. This also makes long names of short ones such as LONGNA~1.
      $place = [IO.Path]::GetFullPath(@($env:TEMP, $env:TMP | Where-Object { $_ })[0]).TrimEnd('\')
      $user = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\') + '\'
      if (-not "$place\".StartsWith($user, 'OrdinalIgnoreCase')) { return }
      for ($above = $place; $above.Length -gt $user.Length; $above = [IO.Path]::GetDirectoryName($above)) { if (Test-Link $above) { return } }
      foreach ($name in Get-Names $place) {
        $isOurs = $name -cmatch '^midnight-avatars-(worker-[0-9A-Za-z]{6}|check)$' -and [IO.Directory]::Exists("$place\$name")
        if ($isOurs -and -not (Test-Link "$place\$name")) { "$place\$name" }
      }
    } catch { }
  }

  # Whether a process that such a folder names still runs.
  function Test-InUse([string]$Folder) {
    $ids = @(foreach ($name in Get-Names $Folder) { if ($name -match '^trial-(\d+)-') { $Matches[1] } })
    if ([IO.File]::Exists("$Folder\channel")) { $ids += [IO.File]::ReadAllText("$Folder\channel").Trim() }
    [bool]($ids | Where-Object { $_ -match '^[1-9]\d{0,8}$' -and (Get-Process -Id $_ -ErrorAction SilentlyContinue) })
  }

  # Delete these folders, and give back the paths of what stays. One that cannot be deleted stops nothing.
  function Clear-Left([string[]]$Folders) {
    foreach ($folder in $Folders) {
      $place, $name = [IO.Path]::GetDirectoryName($folder), [IO.Path]::GetFileName($folder)
      $stays = @($name)
      try { if (-not (Test-InUse $folder)) { $stays = @(Clear-Own $name $place) } } catch { }
      foreach ($one in $stays) { "$place\$one" }
    }
  }

  # Whether two names, or two folders, are the same, as server/setup/linux.ts compares them: Windows puts \\?\ before some folders. With -eq a
  # folder with ss in its name would be the same as one with the German letter for it.
  function Test-Same([string]$One, [string]$Other) {
    $plain = @(foreach ($text in $One, $Other) { ($text -replace '^\\\\\?\\' -replace '[\\/]+$').Replace('/', '\') })
    [string]::Equals($plain[0], $plain[1], 'OrdinalIgnoreCase')
  }

  # What the app has noted of its own Linux before it brought that in (server/setup/face.ts): its name, its folder, and its id, which is missing
  # when it was broken off there. Nothing when there is no note of one, or it makes no sense.
  function Read-Note {
    if (-not [IO.File]::Exists("$data\face.json")) { return }
    $text = Invoke-Patiently { [IO.File]::ReadAllText("$data\face.json") }
    try {
      $linux = (ConvertFrom-Json $text).linux
      $id = if ('id' -in $linux.PSObject.Properties.Name) { $linux.id }
      $isWhole = $linux.name -is [string] -and $linux.folder -is [string] -and ($id -is [string] -or 'id' -notin $linux.PSObject.Properties.Name)
      if ($isWhole) { @{ name = $linux.name; folder = $linux.folder; id = $id } }
    } catch { }
  }

  # A key of the registry, to read it. A PowerShell of 32 bits would be shown another one without the word for 64.
  function Open-Key([string]$Path) {
    $hive, $inside = $Path -split '\\', 2
    [Microsoft.Win32.RegistryKey]::OpenBaseKey(@{ HKCU = 'CurrentUser'; HKLM = 'LocalMachine' }[$hive], 'Registry64').OpenSubKey($inside)
  }

  # Every Linux in WSL, as Windows notes it. wsl.exe is not asked, because it waits for a key where WSL is not set up.
  function Get-Linuxes {
    $all = Open-Key $wsl.linuxes
    if ($null -eq $all) { return }
    foreach ($id in $all.GetSubKeyNames()) {
      $key = $all.OpenSubKey($id)
      if ($null -ne $key -and $key.GetValue('DistributionName')) {
        [pscustomobject]@{ id = $id; name = [string]$key.GetValue('DistributionName'); folder = [string]$key.GetValue('BasePath') }
      }
    }
  }

  # The app's own Linux, and others that are in its place: with its name, or in its folder. It is the app's only when name, folder and id are
  # those of the note, as `ourOwn` and `taken` in server/setup/face.ts have it.
  function Find-Linux($Note) {
    $ours = $null
    $others = @(foreach ($one in Get-Linuxes) {
      $hasName = Test-Same $one.name $linuxName
      $isHere = Test-Same $one.folder $linuxFolder
      $isNoted = $hasName -and $isHere -and $null -ne $Note -and (Test-Same $one.name $Note.name) -and (Test-Same $one.folder $Note.folder) -and
        ($null -eq $Note.id -or (Test-Same $one.id $Note.id))
      if ($isNoted -and $null -eq $ours) { $ours = $one } elseif ($hasName -or $isHere) { $one }
    })
    @{ ours = $ours; others = $others }
  }

  # Have WSL do something with the app's own Linux, and with no other one. It gets no window and nothing to read, and does not wait for ever.
  # Gives back what was in the way, as the end of a sentence, or nothing.
  function Invoke-Wsl([string]$What, [int]$Seconds) {
    $start = New-Object Diagnostics.ProcessStartInfo $wsl.program, "$What $linuxName"
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WorkingDirectory = $env:SystemRoot
    foreach ($stream in 'Input', 'Output', 'Error') { $start."RedirectStandard$stream" = $true }
    $before = $env:WSL_UTF8
    $env:WSL_UTF8 = '1'
    try { $process = [Diagnostics.Process]::Start($start) } finally { $env:WSL_UTF8 = $before }
    try {
      $process.StandardInput.Close()
      $said = $process.StandardOutput.ReadToEndAsync(), $process.StandardError.ReadToEndAsync()
      if (-not $process.WaitForExit($Seconds * 1000)) {
        $process.Kill()
        return 'because WSL took too long'
      }
      if ($process.ExitCode -eq 0) { return }
      # Only the code is the same in every language: Wsl/Service/E_ACCESSDENIED. An older WSL has a zero after each letter.
      $text = @(foreach ($one in $said) { if ($one.Wait(2000)) { $one.Result } }) -join ' '
      if ($text.Replace("`0", '') -match '\bWsl(/\w+)*/(\w+)') { "and WSL gives the reason $($Matches[2])" } else { 'and WSL gives no reason' }
    } finally {
      $process.Dispose()
    }
  }

  # Remove the app's own Linux with everything in it. When that does not go, this gives back what is still to be done, for the user.
  function Remove-Linux($Note) {
    $failed = "The app's Linux $linuxName could not be removed"
    $byHand = "enter this in a terminal, which deletes it with everything in it: wsl --unregister $linuxName"
    try {
      # Looked at anew, because the question may have waited for a long time.
      $linux = Find-Linux $Note
      if ($linux.others.Count -gt 0) { return }
      if ($null -ne $linux.ours) {
        $package = Open-Key $wsl.package
        if ($null -eq $package -or -not $package.GetValue('Version')) {
          return "$failed, because WSL is not set up any more. Delete the folder $linuxFolder yourself. Or set up WSL again, and then $byHand"
        }
        Say "Removing the Linux $linuxName."
        [void](Invoke-Wsl '--terminate' $wsl.endSeconds)
        $why = Invoke-Wsl '--unregister' $wsl.removeSeconds
        # Windows has the last word on it.
        if (@(Get-Linuxes | Where-Object { Test-Same $_.id $linux.ours.id }).Count -gt 0) {
          if (-not $why) { $why = 'although WSL says that it was' }
          return "$failed, $why. Restart Windows, and then $byHand"
        }
      }
    } catch {
      return "${failed}: $((Get-Reason $_).TrimEnd('.')). Restart Windows, and then $byHand"
    }
    # WSL does not say it when it could not delete the disk. When the folder is a link, somebody has chosen the place that it leads to.
    $disk = "$linuxFolder\ext4.vhdx"
    if ([IO.File]::Exists($disk) -and -not (Test-Link $linuxFolder)) { try { Invoke-Patiently { [IO.File]::Delete($disk) } } catch { } }
    # WSL makes a folder for a Linux in the start menu, and leaves it there when it is empty.
    $entry = "$startMenu\$linuxName"
    if ($startMenu -and (Test-Empty $entry)) { try { [IO.Directory]::Delete($entry, $false) } catch { } }
    if ([IO.File]::Exists($disk)) { "The disk of the app's Linux could not be deleted. Restart Windows, and then delete it yourself: $disk" }
  }

  function Join-Names([string[]]$Names) {
    $more = if ($Names.Count -gt 10) { " and $($Names.Count - 10) more" }
    "$(@($Names | Select-Object -First 10) -join ', ')$more"
  }

  function Remove-All([string]$Clone) {
    $hasShortcut = Test-Shortcut
    $left = @(Get-Left)
    if (-not [IO.Directory]::Exists($data) -and -not $hasShortcut -and $left.Count -eq 0) {
      Say 'There is nothing to remove.'
      return
    }
    Assert-NotRunning
    $record = Read-Record
    $note = Read-Note
    # When that cannot be read, Remove-Linux says so.
    $linux = try { Find-Linux $note } catch { @{ ours = $null; others = @() } }
    $isLinuxThere = $null -ne $note -and $linux.others.Count -eq 0 -and ($null -ne $linux.ours -or [IO.File]::Exists("$linuxFolder\ext4.vhdx"))
    # Without a record, what is whole in these stays.
    $places = @('models', 'tools' | Where-Object { [IO.Directory]::Exists("$data\$_") } | ForEach-Object { "$data\$_" })
    if ([IO.Directory]::Exists("$data\downloads") -and -not (Test-Link "$data\downloads") `
        -and (Get-Names "$data\downloads" | Where-Object { "downloads\$_" -cnotmatch $ownFiles })) { $places += "$data\downloads" }
    # The app last of all: this script lies in it, and has to be there still when removing was broken off.
    $whole = @('node.new', 'node.old', 'node', 'app.new', 'app.old', 'app' | Where-Object { (Test-Own "$data\$_") -or (Test-Empty "$data\$_") })
    $goes = @(
      if ($whole -like 'app*') { 'the app' }
      if ($whole -like 'node*') { 'its Node' }
      if ($null -ne $record -and $record.files.Count -gt 0) { 'the models and programs it has fetched' }
      'its settings and records'
    )
    Say "This deletes what Midnight Avatars has put into $($data):"
    Say "  $($goes -join ', ')"
    if ($isLinuxThere) { Say "  and its own Linux in WSL, $linuxName, with everything in it" }
    if ($hasShortcut) { Say '  and its entry in the start menu' }
    if ($left.Count -gt 0) { Say "  and what talks that were broken off have left in $([IO.Path]::GetDirectoryName($left[0]))" }
    if ($whole.Count -gt 0) {
      Say "These folders in it go with everything in them: $($whole -join ', '). If something of your own is in there, take it out first."
    }
    Say 'Everything else that you have put there yourself stays.'
    if ($places.Count -gt 0 -and $null -eq $record) {
      Say "Every whole file in $($places -join ' and ') stays, because no record can be read of what the app has fetched."
      Say 'Look there for what you do not need.'
    }
    foreach ($one in $linux.others) {
      Say "The Linux $($one.name) in $($one.folder -replace '^\\\\\?\\') stays, because this app has not put it there."
    }
    if ($Clone) { Say "The folder $Clone stays. Delete it yourself if you do not need it." }
    # Also when the setup page has opened Anthropic's installer for it: it holds the user's login, and may be in use elsewhere.
    Say 'Claude Code stays as it is, and so does WSL with every Linux of your own in it.'
    Say 'If you no longer need Claude Code, remove it as Anthropic describes at https://code.claude.com/docs/en/setup.'
    if (-not (Read-Answer 'Delete it?' $false -Wanted)) {
      Say 'Nothing was deleted.'
      return
    }
    # Avatars that lie elsewhere, behind a link, are not deleted, so there is nothing to ask.
    $isAsked = [IO.Directory]::Exists("$data\avatars") -and -not (Test-Link "$data\avatars")
    $isKept = $isAsked -and (Read-Answer 'Keep your avatars and their memories?' $true)
    # It may have been started while the question waited.
    Assert-NotRunning
    if ($hasShortcut) { [IO.File]::Delete("$startMenu\$shortcutName") }
    $stillLeft = @(Clear-Left $left)
    $problem = ''
    if ([IO.Directory]::Exists($data)) {
      # First of all, because it uses the folder of the app as long as it runs. When it cannot be removed, the rest goes all the same.
      if ($null -ne $note) { $problem = Remove-Linux $note }
      try {
        if ($linux.others.Count -eq 0 -and -not $problem -and (Test-Empty $linuxFolder)) {
          Invoke-Patiently { [IO.Directory]::Delete($linuxFolder, $false) }
        }
        if ($isAsked -and -not $isKept) { Remove-Tree "$data\avatars" }
        foreach ($name in $whole -ne 'app') { Remove-Own "$data\$name" }
        $stays = @()
        if ($null -ne $record) {
          Remove-Fetched $record
          $stays = @(foreach ($name in 'models', 'tools') { Clear-Own $name })
        }
        # The record only now, when nothing is left that it names. After it the note of the Linux, unless something of that is left.
        $names = @('downloads', 'talk') + @(Get-Names $data | Where-Object { $_ -cmatch $ownFiles -and $_ -ne 'face.json' })
        if (-not $problem) { $names += 'face.json' }
        $stays += @(foreach ($name in $names) { Clear-Own $name })
        if ('app' -in $whole) { Remove-Own $appFolder }
      } catch {
        throw "$(Get-Reason $_) Close what still uses the folder, and start this again to delete the rest. $problem".Trim()
      }
      Exit-Setup
      $rest = @(Get-Names $data)
      $isNamed = @('models', 'tools', 'downloads', 'talk') + $stays + $(if ($isKept) { 'avatars' }) + $(if ($problem) { 'linux', 'face.json' })
      $others = @($rest | Where-Object { $_ -notin $isNamed }) + $stays
      if ($rest.Count -eq 0) { Invoke-Patiently { [IO.Directory]::Delete($data, $false) } }
      if ($isKept) { Say "Your avatars and their memories are still in $data\avatars." }
      if ($others.Count -gt 0) { Say "The folder $data stays, because something else lies in it: $(Join-Names $others)." }
    }
    if ($stillLeft.Count -gt 0) {
      Say "Not deleted, because it is in use or not the app's: $(Join-Names $stillLeft). It may have words of your talks in it. Look there later, and delete it yourself."
    }
    if ($problem) {
      Say 'Everything else was removed.'
      throw $problem
    }
    Say 'Midnight Avatars was removed.'
  }

  # Whether this window has administrator rights.
  function Test-Administrator {
    (New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  }

  # What a window starts has the rights of the window. The app starts a Claude Code that runs commands.
  function Confirm-Rights {
    if (-not $isAdministrator) { return }
    Say 'This window has administrator rights. Everything that is started from it gets them too, also Claude Code and every command it runs.'
    if (-not (Read-Answer 'Go on all the same?' $false)) {
      throw 'Nothing was installed or started. Open PowerShell without administrator rights, and start this again there.'
    }
  }

  $code = 1
  $protocols = [Net.ServicePointManager]::SecurityProtocol
  $startedIn = [Environment]::CurrentDirectory
  try {
    if ($args.Count -gt 0) { throw "This does not know $($args[0]). It knows -From <folder or zip>, -Update, -Remove, -NoStart, -Shortcut and -Yes." }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'Midnight Avatars needs a 64-bit Windows.' }
    [Net.ServicePointManager]::SecurityProtocol = 'Tls12'

    # The folder with the app that this script lies in, if it does.
    $own = ''
    if ($PSScriptRoot) {
      $above = [IO.Path]::GetDirectoryName($PSScriptRoot)
      if ($above -and (Read-App $above)) { $own = $above }
      if ([IO.File]::Exists("$PSScriptRoot\fixed.json")) { $fixed = ConvertFrom-Json ([IO.File]::ReadAllText("$PSScriptRoot\fixed.json")) }
    }
    $isAdministrator = Test-Administrator
    if ($ValuesForTests) {
      $fixed = Read-TestValues $ValuesForTests
      $startMenu = $fixed.startMenu
      $pauses = @($fixed.pauses)
      $silentSeconds = $fixed.silentSeconds
      $packagesRoom = $fixed.packagesRoom
      $wsl = $fixed.wsl
      $oneDrive = $fixed.oneDrive
      $isAdministrator = 'isAdministrator' -in $fixed.PSObject.Properties.Name -and $fixed.isAdministrator
      if ($null -ne $fixed.answers) { $answers = [Collections.ArrayList]@($fixed.answers) }
    }
    if ($From) {
      # A path in quotes that ends with \ arrives with the last quote in it.
      $From = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($From.Trim('"')).TrimEnd('\')
      if (-not [IO.File]::Exists($From) -and -not (Read-App $From)) { throw "There is no Midnight Avatars at $From. Give its folder or its zip." }
      if ($From -eq $appFolder) { throw "$From is the installed copy itself." }
    }

    # Windows does not let a folder be moved or deleted while a program is in it, and this one may have been started there.
    [Environment]::CurrentDirectory = $env:SystemRoot
    Enter-Setup
    if (-not $Remove) { foreach ($one in $nodeFolder, $appFolder) { Restore-Folder $one } }
    $isInstalled = [bool](Read-App $appFolder)
    $isInOneDrive = $own -and $own -ne $appFolder -and (Test-OneDrive $own)
    if ($Remove) {
      Remove-All $(if ($own -ne $appFolder -or -not (Test-Own $appFolder)) { $own })
    } elseif ($Update) {
      if (-not $isInstalled) {
        if ($own -and -not $isInOneDrive) { throw "This copy runs from where it lies, in $own. Put a newer one there, and start that." }
        throw 'Midnight Avatars is not installed yet, so there is nothing to update.'
      }
      if (-not $From -and -not $fixed.app.url) { throw 'This version does not know yet where newer ones are. Fetch one yourself, and give its folder or zip with -From.' }
      if ($From -or (Test-Newer)) {
        Confirm-Rights
        Assert-Place $appFolder
        # It was asked for, so where nobody can be asked it is done.
        Say "The folder $appFolder goes with everything in it when the new one takes its place. If something of your own is in there, take it out first."
        if (Read-Answer 'Go on?' $true) { Update-App $From } else { Say 'Nothing was changed.' }
      } else {
        Say 'There is no newer version here than the installed one.'
      }
    } else {
      # A copy that somebody has fetched themselves runs from where it lies, unless OneDrive keeps that folder. The installed one does as well.
      $isMoved = $isInOneDrive -and -not $From
      $folder = if ($own -and -not $From -and -not $isMoved) { $own } else { $appFolder }
      $isMissing = $folder -eq $appFolder -and -not $isInstalled
      if ($From -and $isInstalled) { throw 'Midnight Avatars is installed already. Add -Update to put this copy in its place.' }
      if ($isMissing -and -not $From -and -not $isMoved -and -not $fixed.app.url) { throw 'This version has to be started from its downloaded folder, with setup\start-app.ps1.' }
      Confirm-Rights
      $isNew = (Read-Mark "$folder\node_modules") -eq ''
      if ($isMoved -and $isMissing) { Say "OneDrive keeps this folder in the cloud, and would upload thousands of files that the app needs. So the app gets a place of its own, $appFolder, and runs there." }
      if ($isNew) { Say "Midnight Avatars is installed into $data, and its packages into $folder\node_modules, which belongs to them alone. Nothing else on this PC is changed." }
      [void][IO.Directory]::CreateDirectory($data)
      Enter-Setup
      Install-Node
      if ($isMissing) {
        # It may still run from there, and then the packages could not be installed.
        if ($isMoved) { Assert-NotRunning }
        Expand-App $(if ($isMoved) { $own } else { $From })
        Switch-Folder $appFolder
      } elseif ($isMoved) {
        Update-FromOneDrive $own
      } elseif ($folder -eq $appFolder -and (Test-Own $appFolder) -and (Test-Newer)) {
        $question = "Version $($fixed.app.version) is newer than the installed one. When it takes its place, the folder $appFolder goes with everything in it. Put it there?"
        if (Read-Answer $question $false) { Update-App '' }
      }
      Install-Packages $folder
      # One that leads to a folder that may be deleted now is of no use.
      $isAstray = $isMoved -and (Test-Shortcut) -and -not (Test-Shortcut $folder)
      if ($Shortcut -or $isAstray -or ($isNew -and -not (Test-Shortcut) -and (Read-Answer 'Make an entry in the start menu?' $false))) { Add-Shortcut $folder }
      if ($isMoved) {
        $starts = if (Test-Shortcut $folder) { 'Midnight Avatars in the start menu' } else { "$folder\Start Midnight Avatars.cmd" }
        Say "The app is in $folder, and $starts starts it. The folder $own is not needed any more: you can delete it."
        # Its Linux sees only the folder of the app that it was installed from (server/setup/face.ts).
        $note = if ($isMissing) { Read-Note }
        if ($null -ne $note -and $note.id) { Say 'The face still looks for the app in the old folder. The app shows it the new one as it starts, which takes a few minutes. Nothing is fetched for that.' }
      }
      Exit-Setup
      if ($NoStart) {
        Say 'Everything the app needs to start is there.'
      } else {
        Invoke-Node $folder "$folder\server\app\main.ts"
        if ($LASTEXITCODE -ne 0) { throw 'Midnight Avatars has ended with a fault, see above.' }
      }
    }
    $code = 0
  } catch {
    Say ''
    Say (Get-Reason $_)
    if ($Wait) { [void](Read-Host 'Press Enter to close this window') }
  } finally {
    Exit-Setup
    [Net.ServicePointManager]::SecurityProtocol = $protocols
    try { [Environment]::CurrentDirectory = $startedIn } catch { }   # it may be gone
    $global:LASTEXITCODE = $code
  }
}

$global:LASTEXITCODE = 1
Start-MidnightAvatars @args
if ($PSCommandPath) { exit $LASTEXITCODE }
