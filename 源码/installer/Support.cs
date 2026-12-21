using System;
using System.Linq;
using System.IO;
using System.Windows.Forms;
using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Diagnostics;
using System.Threading;
using System.Reflection;
[assembly: AssemblyTitle("灵语 Lingua · 运行支持")]
[assembly: AssemblyVersion("1.2.5.12")]
partial class Support {
 static string Root=AppDomain.CurrentDomain.BaseDirectory;
 static bool Lab=File.Exists(Path.Combine(Root,"lab-12"));
 static string Home=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Lab?"local.lingua.desktop12-lab":"local.lingua.desktop12");
 static string Folder=Path.Combine(Home,"profile","tls");
 static string Pfx=Path.Combine(Folder,"localhost.sealed"), Owner=Path.Combine(Folder,"root.owner");
 static string Legacy=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"BabelTower","cert","bridge.pfx");
 static byte[] Seal(byte[] b){return ProtectedData.Protect(b,null,DataProtectionScope.CurrentUser);}
 static byte[] Open(string path){return ProtectedData.Unprotect(File.ReadAllBytes(path),null,DataProtectionScope.CurrentUser);}
 static void CheckPath(string target) {
   for(var d=new DirectoryInfo(target);d!=null;d=d.Parent)
    if(d.Exists && (d.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException();
 }
 static bool Matches(X509Certificate2 x, X509Certificate2 y){return x.RawData.SequenceEqual(y.RawData);}
 static X509Certificate2 Owned(){
   var ca=new X509Certificate2(Open(Owner));
   if(!ca.Subject.StartsWith("CN=Lingua localhost ",StringComparison.Ordinal)||ca.Subject!=ca.Issuer||ca.HasPrivateKey)throw new Exception();
   return ca;
 }
 static bool Valid(bool own){
   try{
    using(var x=new X509Certificate2(own?Open(Pfx):File.ReadAllBytes(Legacy),own?"":"btabridge",X509KeyStorageFlags.EphemeralKeySet))
    using(var chain=new X509Chain()){
     if(!x.HasPrivateKey||x.NotAfter<=DateTime.Now.AddDays(3)||x.GetNameInfo(X509NameType.DnsName,false)!="localhost")return false;
     chain.ChainPolicy.ApplicationPolicy.Add(new Oid("1.3.6.1.5.5.7.3.1"));
     // Private issuers have no CRL. Require a complete valid Windows chain,
     // serverAuth, localhost, and exact local issuer. Never used for internet TLS.
     if(x.Issuer!="CN=BabelTower Root CA" && !x.Issuer.StartsWith("CN=Lingua localhost "))return false;
     chain.ChainPolicy.RevocationMode=X509RevocationMode.NoCheck;
     if(!chain.Build(x))return false;
     var ca=chain.ChainElements.Cast<X509ChainElement>().Last().Certificate;
     return own ? Matches(ca,Owned()) : ca.Subject=="CN=BabelTower Root CA";
    }
   }catch{return false;}
 }
 static void Cleanup(){
   CheckPath(Folder);
   if(!File.Exists(Owner)){if(File.Exists(Pfx))throw new IOException();return;}
   using(var ca=Owned())
   using(var store=new X509Store(StoreName.Root,StoreLocation.CurrentUser)){
     store.Open(OpenFlags.ReadWrite);
     foreach(var x in store.Certificates.Find(X509FindType.FindByThumbprint,ca.Thumbprint,false))
      if(Matches(x,ca)&&!x.HasPrivateKey)store.Remove(x);
     if(store.Certificates.Find(X509FindType.FindByThumbprint,ca.Thumbprint,false).Count!=0)throw new IOException();
   }
   File.Delete(Pfx);File.Delete(Owner);
   if(!Directory.EnumerateFileSystemEntries(Folder).Any())Directory.Delete(Folder);
 }
 static void Generate(bool test){
   CheckPath(Folder);
   var acl=new DirectorySecurity();
   acl.SetAccessRuleProtection(true,false);
   acl.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
   Directory.CreateDirectory(Folder,acl);
   if(File.Exists(Owner)||File.Exists(Pfx))throw new IOException();
   using(var rsa=new RSACng(3072))
   using(var key=new RSACng(2048)){
    var now=DateTimeOffset.UtcNow.AddMinutes(-10);
    var r=new CertificateRequest("CN=Lingua localhost "+Guid.NewGuid().ToString("N"),rsa,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
    r.CertificateExtensions.Add(new X509BasicConstraintsExtension(true,true,0,true));
    r.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign|X509KeyUsageFlags.CrlSign,true));
    var usage=new OidCollection();usage.Add(new Oid("1.3.6.1.5.5.7.3.1"));
    r.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(usage,false));
    using(var ca=r.CreateSelfSigned(now,now.AddDays(398))){
     var req=new CertificateRequest("CN=localhost",key,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
     req.CertificateExtensions.Add(new X509BasicConstraintsExtension(false,false,0,true));
     req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature|X509KeyUsageFlags.KeyEncipherment,true));
     req.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(usage,false));
     var san=new SubjectAlternativeNameBuilder();san.AddDnsName("localhost");san.AddIpAddress(IPAddress.Loopback);san.AddIpAddress(IPAddress.IPv6Loopback);
     req.CertificateExtensions.Add(san.Build());
     using(var leaf=req.Create(ca,now,now.AddDays(397),Guid.NewGuid().ToByteArray()))
     using(var full=leaf.CopyWithPrivateKey(key)){
      var bytes=full.Export(X509ContentType.Pfx,"");
      File.WriteAllBytes(Owner,Seal(ca.RawData));
      File.WriteAllBytes(Pfx,Seal(bytes));Array.Clear(bytes,0,bytes.Length);
      if(test){
       using(var x=new X509Certificate2(Open(Pfx),"",X509KeyStorageFlags.EphemeralKeySet))
        if(!x.HasPrivateKey||!Matches(x,full)||!Matches(ca,Owned()))throw new Exception();
       return;
      }
      using(var store=new X509Store(StoreName.Root,StoreLocation.CurrentUser)){
       store.Open(OpenFlags.ReadWrite);store.Add(new X509Certificate2(ca.RawData));
      }
     }
    }
   }
 }
 static int Status(){return Valid(true)?0:Valid(false)?11:12;}
 static int Setup(){
   if(Valid(true))return 0;
   if(Lab||!File.Exists(Path.Combine(Root,"deployed-12")))return 13;
   if(MessageBox.Show("为游戏内快速翻译，在当前 Windows 用户的受信任根证书库添加一个专用本地根。它可建立服务器信任，生成后立即销毁根私钥，仅保留本机 localhost 证书及加密的服务私钥。续期将移除旧的灵语专用根。拒绝仍可使用较慢的备用通道。\n\n是否继续？Windows 可能再次请求确认。","灵语 Lingua · 本机 HTTPS",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return 14;
   Cleanup();
   Generate(false);
   return Valid(true)?0:15;
 }
 static int Stop(string exe){
   var full=Path.GetFullPath(exe);
   var name=Path.GetFileNameWithoutExtension(full);if(name!="lingua-desktop-12" && name!="lingua-desktop-11" && name!="lingua-desktop-10")return 21;
   var own=Process.GetProcessesByName(name).Where(p=>String.Equals(p.MainModule.FileName,full,StringComparison.OrdinalIgnoreCase)).ToArray();
   if(own.Length==0)return 0;
   using(var q=Process.Start(new ProcessStartInfo(full,"--quit-lingua"){UseShellExecute=false,CreateNoWindow=true})){
     if(!q.WaitForExit(12000))return 22;
   }
   return own.All(p=>p.WaitForExit(10000))?0:23;
 }
 [STAThread]static int Main(string[] a){
  try{
   if(a[0]=="data-root")return PrintHome(a[1]=="lab");
   if(a[0]=="status"||a[0]=="migrate"||a[0]=="setup"||a[0]=="remove"){
     Home=ResolveHome(Lab);
     Folder=Path.Combine(Home,"profile","tls");
     Pfx=Path.Combine(Folder,"localhost.sealed");Owner=Path.Combine(Folder,"root.owner");
   }
   switch(a[0]){
    case "relocate":return MoveProgram(a[1],a[2]);
    case "link":
     if(!File.Exists(a[1]))return 0;
     if(a.Length<3||String.IsNullOrEmpty(a[2]))return 2;
     dynamic sh=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
     dynamic link=sh.CreateShortcut(a[1]);
     var actual=(string)link.TargetPath;
     if(String.IsNullOrEmpty(actual)||!Path.IsPathRooted(actual)||!Path.IsPathRooted(a[2]))return 2;
     return String.Equals(Path.GetFullPath(actual),Path.GetFullPath(a[2]),StringComparison.OrdinalIgnoreCase)?1:2;
    case "status":return Status();
    case "migrate":
     // Do not take ownership of a shared BabelTower certificate. Windows controls trust consent.
     if(Lab||!File.Exists(Path.Combine(Root,"deployed-12"))||Status()!=11)return 0;
     CheckPath(Folder);
     if(File.Exists(Owner)||File.Exists(Pfx))return 15;
     try{Generate(false);if(Valid(true))return 0;}
     finally{if(!Valid(true)&&File.Exists(Owner))Cleanup();}
     return 15;
    case "setup":return Setup();
    case "remove":if(!Lab&&File.Exists(Path.Combine(Root,"deployed-12")))Cleanup();return 0;
    case "stop":return Stop(a[1]);
    case "selftest":
     if(!Lab)return 24;
     Folder=Path.Combine(Path.GetTempPath(),"lingua-test-"+Guid.NewGuid().ToString("N"));
     Pfx=Path.Combine(Folder,"localhost.sealed");Owner=Path.Combine(Folder,"root.owner");
     Generate(true);File.WriteAllBytes(Path.Combine(Root,"fixture.cer"),Owned().RawData);
     File.Copy(Pfx,Path.Combine(Root,"fixture.sealed"));File.Delete(Pfx);File.Delete(Owner);Directory.Delete(Folder);return 0;
   }
  }catch{return 30;}
  return 31;
 }
}
