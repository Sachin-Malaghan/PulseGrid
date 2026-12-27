// The free voices built into Windows. Used when no AI key is saved and PulseGrid runs on a Windows PC.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from './render.ts';

// The words are read from a file, never placed in the command.
const SCRIPT = `
param([string]$dir, [string]$voice)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Wait-Op($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $t.Wait(); $t.Result }
$s = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$all = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
$pick = $all | Where-Object { $_.DisplayName -like "*$voice*" } | Select-Object -First 1
if (-not $pick) { $pick = $all | Where-Object { $_.Language -like 'en*' } | Select-Object -First 1 }
if (-not $pick) { throw 'No English voice is installed' }
$s.Voice = $pick
$s.Options.SpeakingRate = 1.12
$lines = [System.IO.File]::ReadAllText((Join-Path $dir 'say.json'), [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$i = 0
foreach ($line in $lines) {
  $stream = Wait-Op ($s.SynthesizeTextToStreamAsync([string]$line)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
  $null = Wait-Op ($reader.LoadAsync([uint32]$stream.Size)) ([uint32])
  $bytes = New-Object byte[] ([int]$stream.Size)
  $reader.ReadBytes($bytes)
  [System.IO.File]::WriteAllBytes((Join-Path $dir "say-$i.wav"), $bytes)
  $i++
}
`;

export const localVoiceAvailable = () => process.platform === 'win32';

export async function localVoice(dir: string, lines: string[], man: boolean): Promise<Buffer[]> {
  await writeFile(join(dir, 'say.ps1'), SCRIPT);
  // A list with one item would otherwise be read back as a single value.
  await writeFile(join(dir, 'say.json'), JSON.stringify(lines));
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(dir, 'say.ps1'), dir, man ? 'Ravi' : 'Heera'], { timeoutMs: 180_000 });
  return Promise.all(lines.map((_, i) => readFile(join(dir, `say-${i}.wav`))));
}
