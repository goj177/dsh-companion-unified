import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'

export const windows=process.platform==='win32'
export const privateMode=(stat,mode)=>windows||(stat.mode&0o777)===mode

export function windowsName(name){
  return !!name&&name.length<=255&&!/[<>:"/\\|?*\x00-\x1f]|[ .]$/.test(name)&&
    !/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(name)
}
export function windowsLocalPath(file){
  return typeof file==='string'&&/^[A-Za-z]:\\/.test(file)&&file.slice(3).split('\\').every(windowsName)
}
export function insideDirectory(parent,target,paths=path){
  const relative=paths.relative(parent,target)
  return relative!=='..'&&!relative.startsWith('..'+paths.sep)&&!paths.isAbsolute(relative)
}
export function syncDirectory(folder){
  // Win32 does not support opening a directory as an fsync-able file.
  // Writers still flush the file itself before publishing it.
  if(windows)return false
  const fd=fs.openSync(folder,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
  try{fs.fsyncSync(fd);return true}finally{fs.closeSync(fd)}
}

// NTFS protection is inherited from the profile. Inspect the actual DACL at
// each private boundary. Do not rewrite the user's ACLs or pass paths as code.
const checkAcl=String.raw`
$ErrorActionPreference = 'Stop'
$sid = [System.Security.Principal.SecurityIdentifier]
$trusted = @([System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')
$inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$files = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($inputBytes))
foreach ($file in $files) {
  $acl = Get-Acl -LiteralPath $file
  if ($trusted -notcontains $acl.GetOwner($sid).Value) { exit 1 }
  $rules = $acl.GetAccessRules($true, $true, $sid)
  $allowed = $false
  foreach ($rule in $rules) {
    if ($rule.AccessControlType -ne 'Allow') { continue }
    $id = $rule.IdentityReference.Value
    if ($id -eq 'S-1-3-0' -and ($rule.PropagationFlags -band 2)) { continue }
    if ($trusted -notcontains $id) { exit 1 }
    $allowed = $true
  }
  if (!$allowed) { exit 1 }
}
[Console]::Write('ok')
`
const denied=()=>new Error('无法核实 Windows 私有资料权限，请使用个人用户目录下的本地 NTFS 文件夹并检查 Windows PowerShell')
const checked=new Map()
export function assertWindowsPrivate(...files){
  if(!windows)return
  const pending=new Map()
  for(const file of files){
    if(!windowsLocalPath(file))throw denied()
    const stat=fs.lstatSync(file,{bigint:true})
    if(!stat.isDirectory()&&!stat.isFile()||stat.isSymbolicLink()||stat.isFile()&&stat.nlink!==1n)throw denied()
    // Creating a cache entry also changes the directory's ctime. Reuse a
    // recent directory check by file ID, never across directory replacement.
    const stamp=[stat.dev,stat.ino,stat.isDirectory()?'dir':stat.ctimeNs].join(':')
    const old=checked.get(file)
    if(old?.stamp!==stamp||old.expires<=Date.now())pending.set(file,stamp)
  }
  if(!pending.size)return
  const root=process.env.SystemRoot
  if(!windowsLocalPath(root))throw denied()
  const exe=path.win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const result=spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',checkAcl],{
    shell:false,windowsHide:true,timeout:10000,maxBuffer:65536,encoding:'utf8',
    input:Buffer.from(JSON.stringify([...pending.keys()])).toString('base64')
  })
  if(result.error||result.status!==0||result.stdout.trim()!=='ok')throw denied()
  if(checked.size>1024)checked.clear()
  for(const [file,stamp] of pending)checked.set(file,{stamp,expires:Date.now()+30000})
}
