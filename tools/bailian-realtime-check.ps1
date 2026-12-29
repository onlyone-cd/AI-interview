# Windows PowerShell 7. Synthetic speech only. No local audio or credential files.
param([Parameter(Mandatory)][ValidatePattern('^ws-[a-z0-9]+$')][string]$Workspace,[switch]$Offline)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$synth=[System.Speech.Synthesis.SpeechSynthesizer]::new()
$pcm=[IO.MemoryStream]::new()
try {
  $synth.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Female,[System.Speech.Synthesis.VoiceAge]::Adult,0,[cultureinfo]'zh-CN')
  $synth.SetOutputToAudioStream($pcm,[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,16,1))
  $synth.Speak("三加五等于几？")
  $audio=[byte[]]($pcm.ToArray()+[byte[]]::new(51200))
} finally {$synth.Dispose();$pcm.Dispose()}
Write-Output "synthetic input bytes=$($audio.Length)"
if($Offline){return}
$ws=[Net.WebSockets.ClientWebSocket]::new()
$ws.Options.CollectHttpResponseDetails=$true
$deadline=[Threading.CancellationTokenSource]::new()
function Send-VoiceEvent($payload){
  $payload.event_id='evt_'+[guid]::NewGuid().ToString('N')
  $bytes=[Text.Encoding]::UTF8.GetBytes(($payload|ConvertTo-Json -Compress -Depth 8))
  $null=$ws.SendAsync([ArraySegment[byte]]::new($bytes),[Net.WebSockets.WebSocketMessageType]::Text,$true,$deadline.Token).GetAwaiter().GetResult()
}
function Read-VoiceEvent {
  $buf=[byte[]]::new(524288)
  $offset=0
  do {
    $result=$ws.ReceiveAsync([ArraySegment[byte]]::new($buf,$offset,$buf.Length-$offset),$deadline.Token).GetAwaiter().GetResult()
    if($result.MessageType -eq 'Close'){throw "Closed"}
    $offset+=$result.Count
  }while(!$result.EndOfMessage)
  $msg=[Text.Encoding]::UTF8.GetString($buf,0,$offset)|ConvertFrom-Json
  if($msg.type -eq 'error'){
    Write-Host ("service error code="+($msg.error.code -replace '[^a-zA-Z0-9_.-]',''))
    throw "Service error"
  }
  return $msg
}
try {
  $key=$env:DASHSCOPE_API_KEY
  if(!$key){$key=Read-Host 'DashScope API key' -MaskInput}
  $ws.Options.SetRequestHeader('Authorization','Bearer '+$key.Trim())
  $key=$null
  $deadline.CancelAfter(25000)
  $url="wss://$Workspace.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen-audio-3.1-realtime-flash"
  $null=$ws.ConnectAsync([uri]$url,$deadline.Token).GetAwaiter().GetResult()
  Write-Output "connected HTTP $([int]$ws.HttpStatusCode)"
  Send-VoiceEvent @{type='session.update';session=@{modalities=@('text','audio');instructions='请用中文简短回答问题，只说计算结果。';input_audio_transcription=@{language='zh'};turn_detection=@{type='server_vad';threshold=0.5;silence_duration_ms=1200}}}
  $outBytes=0;$chunks=0;$reply='';$heard='';$done=$false;$peak=0
  while(!$done){
    $event=Read-VoiceEvent
    switch($event.type){
      'session.updated' {
        Write-Output "session ready"
        for($i=0;$i -lt $audio.Length;$i+=3200){
          Send-VoiceEvent @{type='input_audio_buffer.append';audio=[Convert]::ToBase64String($audio,$i,[Math]::Min(3200,$audio.Length-$i))}
          Start-Sleep -Milliseconds 98
        }
      }
      'input_audio_buffer.speech_started' {Write-Output 'speech started'}
      'input_audio_buffer.speech_stopped' {Write-Output 'speech stopped'}
      'conversation.item.input_audio_transcription.delta' {$heard=$event.text+$event.stash}
      'conversation.item.input_audio_transcription.completed' {if($event.transcript){$heard=$event.transcript}}
      'response.audio_transcript.delta' {$reply+=$event.delta}
      'response.audio.delta' {
        $part=[Convert]::FromBase64String($event.delta)
        $outBytes+=$part.Length;$chunks++
        for($j=0;$j+1 -lt $part.Length;$j+=32){$peak=[Math]::Max($peak,[Math]::Abs([int][BitConverter]::ToInt16($part,$j)))}
      }
      'response.done' {$done=$true;Write-Output "status=$($event.response.status)"}
    }
  }
  Write-Output "heard=$heard reply=$reply chunks=$chunks audioBytes=$outBytes peak=$peak"
  if(!$peak -or $event.response.status -ne 'completed'){throw 'No audio'}
  if($reply -notmatch '8|八'){throw 'Unexpected reply'}
  $null=$ws.CloseOutputAsync(1000,'done',$deadline.Token).GetAwaiter().GetResult()
}catch{
  Write-Output "check failed HTTP $([int]$ws.HttpStatusCode) at line $($_.InvocationInfo.ScriptLineNumber) $($_.Exception.GetBaseException().GetType().Name)"
  exit 1
}finally{$ws.Dispose();$deadline.Dispose()}
