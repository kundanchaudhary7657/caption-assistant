param([string]$Binary = "$PSScriptRoot\..\AnswerWriter.exe")
$ErrorActionPreference="Stop"
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$type=[Reflection.Assembly]::LoadFile((Resolve-Path $Binary).Path).GetType("AnswerWriter")
$flags=[Reflection.BindingFlags]"Instance,NonPublic"
$file=[IO.Path]::GetTempFileName()
function New-TestWriter {
 $writer=[Activator]::CreateInstance($type,$true)
 $type.GetField("checkpoint",$flags).SetValue($writer,$file)
 return $writer
}
try{
 $writer=New-TestWriter
 $type.GetField("response",$flags).SetValue($writer,"first")
 $type.GetField("anchor",$flags).SetValue($writer,5)
 $save=$type.GetMethod("SaveConfirmed",$flags)
 $params=@("note`nanswer")
 if($save.GetParameters().Count -eq 2){$params+=6}
 $save.Invoke($writer,$params)
 foreach($doc in @("note`nanswer","edited notes`nanswer`nmore notes","answer`nafter")){
  $writer=New-TestWriter
  $type.GetMethod("Recover",$flags).Invoke($writer,@($doc))
  if($type.GetField("answer",$flags).GetValue($writer) -cne 'answer'){throw "Lost ownership after external notes"}
  $start=$type.GetField("anchor",$flags).GetValue($writer)
  if($start -ne $doc.IndexOf("answer")){throw "Wrong boundary"}
 }
 foreach($doc in @("note`nansWer","note`nanswer`nanswer","note`nanswerEdited")){
  $writer=New-TestWriter
  try{$type.GetMethod("Recover",$flags).Invoke($writer,@($doc));throw "Unsafe recovery"}
  catch{if($_.Exception.ToString() -notmatch 'Managed region uncertain'){throw}}
 }
 "Verified checkpoint restart, outside notes, manual edits and ambiguous matches"
}finally{[IO.File]::Delete($file)}