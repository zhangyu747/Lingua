using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32;

partial class Support {
 const string Locator="DataLocation";
 const string Mark=".lingua-data";
 static string Preferences(bool lab){return lab?@"Software\Lingua\Preview11":@"Software\Lingua\Desktop11";}
 static string DefaultHome(bool lab){
   return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
       lab?"local.lingua.desktop12-lab":"local.lingua.desktop12");
 }
 static string DataFor(string app){
   var standard=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs",Lab?"Lingua11-Lab":"Lingua");
   return Equal(app,standard)?DefaultHome(Lab):app+".LinguaData";
 }
 static string ResolveHome(bool lab){
   using(var key=Registry.CurrentUser.OpenSubKey(Preferences(lab))){
     var raw=key==null?null:key.GetValue(Locator,null,RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
     var dir=DefaultHome(lab);
     if(!string.IsNullOrEmpty(raw)){
       var parts=raw.Split('|');
       Guid id;
       if(parts.Length!=2||!Guid.TryParseExact(parts[1],"N",out id))throw new IOException();
       dir=parts[0];
       if(!dir.EndsWith(".LinguaData",StringComparison.OrdinalIgnoreCase)||dir.StartsWith("\\")||!Equal(Path.GetFullPath(dir),dir))throw new IOException();
       CheckPath(dir);
       var mark=Path.Combine(dir,Mark);
       if((File.GetAttributes(mark)&FileAttributes.ReparsePoint)!=0||File.ReadAllText(mark)!=parts[1])throw new IOException();
     }
     CheckPath(dir);CheckPath(Path.Combine(dir,"profile","config"));CheckPath(Path.Combine(dir,"EBWebView"));
     return dir;
   }
 }
 static int PrintHome(bool lab){
   var bytes=Encoding.UTF8.GetBytes(ResolveHome(lab));
   using(var stream=Console.OpenStandardOutput()){stream.Write(bytes,0,bytes.Length);}
   return 0;
 }
 static bool Within(string child,string parent){
   return Equal(child,parent)||child.StartsWith(parent+"\\",StringComparison.OrdinalIgnoreCase);
 }
 // Only persistent app-owned stores travel with the program. Chromium rebuilds its caches.
 sealed class UserDataMove {
   const string LocalStore=@"EBWebView\EBWebView\Default\Local Storage\leveldb";
   const string Retired=".lingua-retired";
   static readonly string[] Settings={
     @"profile\config\config.json",@"profile\config\dictionary.json",@"profile\config\quickchat.json",
     @"profile\config\gamenames.json",@"profile\config\terminology.custom.json",@"profile\config\stats07.json",
     @"profile\config\speech\voice.json",@"profile\config\speech\voice-usage.json",
     @"profile\config\plugin\selection.json",@"profile\config\plugin\installed.json",@"profile\config\plugin\last.json",
     @"profile\tls\localhost.sealed",@"profile\tls\root.owner"
   };
   readonly string source,dest;
   readonly bool external;
   readonly string cookie=Guid.NewGuid().ToString("N");
   readonly string previousCookie;
   readonly Dictionary<string,byte[]> hashes=new Dictionary<string,byte[]>();
   readonly HashSet<string> createdDirs=new HashSet<string>();
   bool marked;
   public string Step="检查数据目录";
   public UserDataMove(string oldDir,string newDir){
     source=ResolveHome(Lab);dest=DataFor(newDir);external=!Equal(dest,DefaultHome(Lab));
     if(Within(dest,oldDir)||Within(oldDir,dest)||Within(source,dest)||Within(dest,source))throw new IOException();
     if(!Equal(source,DefaultHome(Lab)))previousCookie=File.ReadAllText(Path.Combine(source,Mark));
     CheckTarget();
   }
   static bool Regular(string f){
     CheckPath(Path.GetDirectoryName(f));
     try{
       if((File.GetAttributes(f)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)throw new IOException();
       return true;
     }catch(FileNotFoundException){return false;}catch(DirectoryNotFoundException){return false;}
   }
   static void CheckPrivate(string dir){
     var acl=Directory.GetAccessControl(dir);
     var user=WindowsIdentity.GetCurrent().User;
     if(!acl.AreAccessRulesProtected||!acl.GetOwner(typeof(SecurityIdentifier)).Equals(user)||
       acl.GetAccessRules(true,true,typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>()
          .Any(r=>r.AccessControlType==AccessControlType.Allow&&!user.Equals(r.IdentityReference)))throw new UnauthorizedAccessException();
   }
   void CheckTarget(){
     CheckPath(dest);
     if(File.Exists(dest))throw new IOException();
     if(!Directory.Exists(dest))return;
     if(external){
       CheckPrivate(dest);
       Guid id;
       var retired=Path.Combine(dest,Retired);
       if(Regular(Path.Combine(dest,Mark))||!Regular(retired)||!Guid.TryParseExact(File.ReadAllText(retired),"N",out id))throw new IOException();
     }
     // Never merge two sets of preferences or account data, even on return to AppData.
     if(Settings.Any(n=>Regular(Path.Combine(dest,n)))||Regular(Path.Combine(dest,@"profile\config\plugin\pending.json")))throw new IOException();
     var db=Path.Combine(dest,LocalStore);
     CheckPath(db);
     if(Directory.Exists(db)&&Directory.EnumerateFileSystemEntries(db).Any(f=>!new[]{"LOCK","LOG","LOG.old"}.Contains(Path.GetFileName(f))||!Regular(f)))throw new IOException();
   }
   void EnsureDirectory(string dir){
     CheckPath(dir);
     if(Directory.Exists(dir))return;
     if(!Equal(dir,dest))EnsureDirectory(Path.GetDirectoryName(dir));
     if(Equal(dir,dest)||Equal(dir,Path.Combine(dest,@"profile\tls"))){
       var acl=new DirectorySecurity();
       acl.SetAccessRuleProtection(true,false);
       acl.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
       Directory.CreateDirectory(dir,acl);
       CheckPrivate(dir);
     }else Directory.CreateDirectory(dir);
     CheckPath(dir);
     createdDirs.Add(dir);
   }
   static byte[] Digest(string f){
     if(!Regular(f))throw new IOException();
     using(var stream=File.OpenRead(f))using(var sha=SHA256.Create())return sha.ComputeHash(stream);
   }
   List<string> Files(){
     if(Regular(Path.Combine(source,@"profile\config\plugin\pending.json")))throw new IOException();
     var files=Settings.Where(n=>Regular(Path.Combine(source,n))).ToList();
     var db=Path.Combine(source,LocalStore);
     CheckPath(db);
     if(Directory.Exists(db)){
       foreach(var f in Directory.EnumerateFiles(db)){
         var n=Path.GetFileName(f);
         if(n=="LOCK"||n=="LOG"||n=="LOG.old")continue;
         if(System.Text.RegularExpressions.Regex.IsMatch(n,@"^(CURRENT|MANIFEST-\d+|\d+\.(ldb|sst|log))$")&&Regular(f))
            files.Add(Path.Combine(LocalStore,n));
       }
     }
     return files;
   }
   static FileStream WaitForBrowser(string file){
     for(int i=0;Regular(file);i++){
       try{return File.Open(file,FileMode.Open,FileAccess.Read,FileShare.None);}
       catch(IOException e){
         if(i>=60||((e.HResult&65535)!=32&&(e.HResult&65535)!=33))throw;
         Thread.Sleep(150);
       }
     }
     return null;
   }
   public void Copy(RegistryKey prefs,Stack<Action> undo){
     Step="等待界面偏好保存";
     using(var webLock=WaitForBrowser(Path.Combine(source,LocalStore,"LOCK"))){
       Step="检查数据目录";
       if(!Equal(ResolveHome(Lab),source))throw new IOException();
       CheckTarget();
       var files=Files();
       var bytes=files.Sum(n=>new FileInfo(Path.Combine(source,n)).Length);
       if(new DriveInfo(Path.GetPathRoot(dest)).AvailableFreeSpace<bytes+4194304)throw new IOException("space");
       EnsureDirectory(dest);
       if(external){
         using(var stream=File.Open(Path.Combine(dest,Mark),FileMode.CreateNew,FileAccess.Write))
          using(var writer=new StreamWriter(stream)){writer.Write(cookie);}
         marked=true;
       }
       foreach(var n in files){
         Step=n.StartsWith("EBWebView")?"复制界面偏好":"复制个人设置与统计";
         var from=Path.Combine(source,n);var to=Path.Combine(dest,n);
         EnsureDirectory(Path.GetDirectoryName(to));
         var expected=Digest(from);
         File.Copy(from,to,false);
         hashes.Add(n,expected);
         if(!Digest(to).SequenceEqual(expected))throw new IOException();
       }
       Step="复核原始数据";
       if(!new HashSet<string>(files).SetEquals(Files())||hashes.Any(e=>!Digest(Path.Combine(source,e.Key)).SequenceEqual(e.Value)))throw new IOException();
       Step="登记数据位置";
       ChangeValue(prefs,Locator,external?dest+"|"+cookie:"",undo);
       if(!Equal(ResolveHome(Lab),dest))throw new IOException();
     }
   }
   public bool Clean(bool success){
     try{
       if(!Equal(ResolveHome(Lab),success?dest:source))return false;
       var root=success?source:dest;
       if(success&&Settings.Any(n=>hashes.ContainsKey(n)&&!Regular(Path.Combine(dest,n))))return false;
       if(success&&hashes.Keys.Any(n=>n.StartsWith("EBWebView"))&&!Regular(Path.Combine(dest,LocalStore,"CURRENT")))return false;
       foreach(var e in hashes)if(!Digest(Path.Combine(root,e.Key)).SequenceEqual(e.Value))return false;
       foreach(var n in hashes.Keys)File.Delete(Path.Combine(root,n));
       if(success){
         if(previousCookie!=null){
           var marker=Path.Combine(root,Mark);
           if(!Regular(marker)||File.ReadAllText(marker)!=previousCookie)return false;
           File.Move(marker,Path.Combine(root,Retired));
         }
         var flag=Path.Combine(dest,Retired);
         if(external&&Regular(flag))File.Delete(flag);
       }else{
         if(marked){
           var marker=Path.Combine(root,Mark);
           if(!Regular(marker)||File.ReadAllText(marker)!=cookie)return false;
           File.Delete(marker);
         }
         foreach(var dir in createdDirs.OrderByDescending(n=>n.Length)){
           CheckPath(dir);
           if(!Directory.EnumerateFileSystemEntries(dir).Any())Directory.Delete(dir);
         }
       }
       return true;
     }catch{return false;}
   }
 }
}
