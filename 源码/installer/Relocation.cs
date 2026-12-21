using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

// Runs from the original runtime. The new runtime removes the old inventory
// only after this helper has exited and the new desktop has reported ready.
partial class Support {
 const string DesktopExe="lingua-desktop-12.exe";
 static bool Equal(string a,string b){return string.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
 static string Q(string s){return "\""+s+"\"";}
 static Process StartProgram(string file,string args,string mode=null,string token=null){
   var info=new ProcessStartInfo(file,args){UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Path.GetDirectoryName(file)};
   foreach(var key in new[]{"NODE_OPTIONS","NODE_PATH","LINGUA_MOVE_ID","LINGUA_MOVE_SERVICE"})info.EnvironmentVariables.Remove(key);
   if(mode!=null)info.EnvironmentVariables["LINGUA_MOVE_SERVICE"]=mode;
   if(token!=null)info.EnvironmentVariables["LINGUA_MOVE_ID"]=token;
   return Process.Start(info);
 }
 static int FilesTask(string folder,string verb,string other,bool deferred=false){
   var rt=Path.Combine(folder,"runtime");
   var args=Q(Path.Combine(rt,"manage.cjs"))+" "+verb+(Lab?" lab ":" live ")+Q(other);
   if(deferred)args+=" "+Process.GetCurrentProcess().Id;
   using(var p=StartProgram(Path.Combine(rt,"portable-node","node.exe"),args)){
     if(deferred)return 0;
     while(!p.WaitForExit(100))Application.DoEvents();
     return p.ExitCode;
   }
 }
 static void RequireFree(string from){
   var json=File.ReadAllText(Path.Combine(from,"runtime","files.json"));
   var names=new System.Web.Script.Serialization.JavaScriptSerializer().Deserialize<Dictionary<string,string>>(json).Keys;
   foreach(var n in names.Concat(new[]{"Uninstall.exe","runtime/files.json","runtime/"+(Lab?"lab-12":"deployed-12")})){
     if(n=="runtime/LinguaSupport.exe")continue;
     using(var f=File.Open(Path.Combine(from,n),FileMode.Open,FileAccess.Read,FileShare.None)){}
   }
 }
 static void ChangeValue(RegistryKey key,string name,string value,Stack<Action> undo){
   var before=(string)key.GetValue(name,null,RegistryValueOptions.DoNotExpandEnvironmentNames);
   undo.Push(()=>{if(before==null)key.DeleteValue(name,false);else key.SetValue(name,before,RegistryValueKind.String);});
   key.SetValue(name,value,RegistryValueKind.String);
   if(!Equal(key.GetValue(name) as string,value))throw new IOException();
 }
 static void ChangeLinks(string oldExe,string next,Stack<Action> undo){
   dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
   string title=Lab?"灵语 Lingua 11 独立验收.lnk":"灵语 Lingua.lnk";
   foreach(var special in new[]{Environment.SpecialFolder.DesktopDirectory,Environment.SpecialFolder.Programs}){
     var link=Path.Combine(Environment.GetFolderPath(special),title);
     if(!File.Exists(link))continue;
     if((File.GetAttributes(link)&FileAttributes.ReparsePoint)!=0)throw new IOException();
     dynamic item=shell.CreateShortcut(link);
     if(!Equal((string)item.TargetPath,oldExe))continue;
     var before=File.ReadAllBytes(link);
     undo.Push(()=>File.WriteAllBytes(link,before));
     item.TargetPath=next;item.WorkingDirectory=Path.GetDirectoryName(next);
     string icon=item.IconLocation;
     if(icon.StartsWith(oldExe,StringComparison.OrdinalIgnoreCase))item.IconLocation=next+",0";
     item.Save();
     if(!Equal((string)shell.CreateShortcut(link).TargetPath,next))throw new IOException();
   }
 }
 static string Reason(int code){
   switch(code){
    case 10:return "请选择其他磁盘或目录中的独立空文件夹，不能使用原目录、上下级目录、链接、游戏或系统目录。";
    case 11:return "请先退出 Deadlock。";
    case 12:return "灵语尚未完全退出，请重试。";
    case 13:return "程序文件校验失败，请先用安装包修复。";
    case 25:return "目标磁盘空间不足。";
    case 26:return "目录权限不足，请选择可写入的位置。";
    case 27:return "文件正在使用，请关闭占用程序后重试。";
    case 28:return "新位置的程序或后台服务未能正常启动。";
    case 32:return "数据目录不可用、已有其他数据或路径重叠，请检查目录和待处理的插件操作。";
    case 33:return "用户数据复制或校验失败。";
    case 16:return "程序文件复制或校验失败，请检查目标目录和可用空间。";
    case 29:return "无法更新快捷方式或 Windows 安装记录。";
    default:return "请检查目录、权限及文件占用。";
   }
 }
 static int MoveProgram(string to,string mode){
   string from=Directory.GetParent(Root.TrimEnd('\\')).FullName;
   if(!File.Exists(Path.Combine(Root,Lab?"lab-12":"deployed-12")))return 10;
   string key=@"Software\Microsoft\Windows\CurrentVersion\Uninstall\Lingua11"+(Lab?"-Lab":"");
   string login=Lab?@"Software\Lingua\Preview11\Run":@"Software\Microsoft\Windows\CurrentVersion\Run";
   using(var mutex=new Mutex(false,@"Local\LinguaRelocation"+(Lab?"Lab":"")))
   using(var reg=Registry.CurrentUser.OpenSubKey(key,true))
   using(var prefs=Registry.CurrentUser.CreateSubKey(Preferences(Lab)))
   using(var run=Registry.CurrentUser.OpenSubKey(login,true))
   using(var progress=new Form{Text="灵语 · 更改安装位置",Width=480,Height=132,StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedDialog,ControlBox=false}){
     var label=new Label{Left=22,Top=20,Width=420,Height=30};
     var bar=new ProgressBar{Left=22,Top=58,Width=415};
     progress.Controls.Add(label);progress.Controls.Add(bar);
     Action<int,string> show=(value,text)=>{bar.Value=value;label.Text=text;progress.Refresh();Application.DoEvents();};
     UserDataMove data=null;
     var undo=new Stack<Action>();
     int code=10;bool copied=false,stopped=false,started=false;
     if(!Lab)progress.Show();
     try{
       if(!mutex.WaitOne(0))throw new IOException();
       if(reg==null||!Equal(reg.GetValue("InstallLocation") as string,from))throw new IOException();
       if(to.Length<4||to.Length>168||to.Contains("\"")||to.EndsWith("\\")||!Equal(Path.GetFullPath(to),to))throw new IOException();
       CheckPath(from);CheckPath(to);
       if(Directory.Exists(to)&&Directory.EnumerateFileSystemEntries(to).Any())throw new IOException();
       code=32;
       var home=ResolveHome(Lab);
       if(Within(to,home)||Within(home,to)||Within(home,from)||Within(from,home)||
          File.Exists(Path.Combine(home,"profile","config","plugin","pending.json")))throw new IOException();
       if(!Equal(home,DataFor(to)))data=new UserDataMove(from,to);
       show(12,"检查目标目录、可用空间并校验程序文件…");
       code=FilesTask(from,"stage",to);if(code!=0)throw new IOException();
       copied=true;
       var origin=Path.Combine(from,DesktopExe);
       var next=Path.Combine(to,DesktopExe);
       show(45,"正在关闭原位置的灵语及后台服务…");
       code=12;
       if(Stop(origin)!=0)throw new IOException();
       stopped=true;
       code=27;
       RequireFree(from);
       if(data!=null){
         code=33;
         show(53,"正在校验并迁移配置、词库、统计和界面偏好…");
         data.Copy(prefs,undo);
       }
       show(62,"正在验证新位置的桌面程序和后台服务…");
       code=28;
       string token=Guid.NewGuid().ToString("N");
       using(var signal=new EventWaitHandle(false,EventResetMode.ManualReset,@"Local\LinguaMove-"+token))
       using(var app=StartProgram(next,"",mode,token)){
         started=true;
         var time=Stopwatch.StartNew();
         while(!signal.WaitOne(100)){
           if(app.HasExited||time.ElapsedMilliseconds>45000)throw new IOException();
           Application.DoEvents();
         }
         if(app.HasExited||!Equal(app.MainModule.FileName,next))throw new IOException();
         show(84,"正在更新快捷方式、开机启动和卸载信息…");
         code=29;
         if(!Equal(reg.GetValue("InstallLocation") as string,from))throw new IOException();
         ChangeLinks(origin,next,undo);
         if(run!=null)foreach(var name in new[]{"LinguaDesktop","BabelTowerBridge"}){
           if(Equal(run.GetValue(name) as string,Q(origin)+" --background"))ChangeValue(run,name,Q(next)+" --background",undo);
         }
         var un=Q(Path.Combine(to,"Uninstall.exe"));
         ChangeValue(reg,"DisplayIcon",next,undo);
         ChangeValue(reg,"UninstallString",un,undo);
         ChangeValue(reg,"QuietUninstallString",un+" /S",undo);
         ChangeValue(reg,"InstallLocation",to,undo);
         if(app.HasExited)throw new IOException();
         FilesTask(to,"release-copy",from,true);
       }
       if(data!=null&&!data.Clean(true)){
         if(!Lab)MessageBox.Show("迁移已完成。原数据中有文件发生变化或被占用，已保留这些文件。","灵语");
       }
       show(100,"迁移成功，灵语已使用目标位置的用户数据。");
       if(!Lab)Thread.Sleep(1600);
       return 0;
     }catch(Exception e){
       bool restored=true;
       try{if(started&&Stop(Path.Combine(to,DesktopExe))!=0)restored=false;}catch{restored=false;}
       while(undo.Count!=0){try{undo.Pop()();}catch{restored=false;}}
       if((e.HResult&65535)==32||(e.HResult&65535)==33)code=27;
       if(e is UnauthorizedAccessException)code=26;
       if(e.Message=="space"||(e.HResult&65535)==112)code=25;
       try{
         if(restored&&data!=null&&!data.Clean(false))restored=false;
         if(copied&&restored&&FilesTask(from,"release-copy",to)!=0)restored=false;
       }catch{restored=false;}
       if(stopped)try{StartProgram(Path.Combine(from,DesktopExe),"",mode);}catch{restored=false;}
       if(!Lab)MessageBox.Show(Reason(code)+(code==33?"（"+data.Step+"，错误 "+(e.HResult&65535)+"）":"")+(restored?"\n原安装位置已保留。":"\n原程序仍在原目录，请核对快捷方式和目标目录。"),"灵语 · 迁移失败",MessageBoxButtons.OK,MessageBoxIcon.Warning);
       return code==0?16:code;
     }
   }
 }
}
