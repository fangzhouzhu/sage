using System;
using System.Text;
using System.Drawing;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text.RegularExpressions;

// No global input hooks, window enumeration, clipboard or desktop capture.
class WindowStep {
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h,IntPtr dc,int flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h,int id);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder text,int count);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h,int m,IntPtr w,IntPtr l,int flags,int timeout,out IntPtr result);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(int flags,bool inherit,int access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  struct Rect {public int x,y,r,b;}
  static void Require(bool ok){if(!ok)throw new InvalidOperationException();}
  static void Check(IntPtr h,int pid){
    int owner;GetWindowThreadProcessId(h,out owner);
    Require(owner==pid && IsWindowEnabled(h) && IsWindowVisible(h));
  }
  static IntPtr Send(IntPtr h,int msg,int count,IntPtr data){
    IntPtr result;
    Require(SendMessageTimeout(h,msg,new IntPtr(count),data,2,1000,out result)!=IntPtr.Zero);
    return result;
  }
  static string Read(IntPtr h){
    var p=Marshal.AllocHGlobal(2048);
    try{int n=Send(h,13,1024,p).ToInt32();Require(n>=0&&n<1024);return Marshal.PtrToStringUni(p,n);}
    finally{Marshal.FreeHGlobal(p);}
  }
  static int Main(string[] args){
    try{
      var desktop=OpenInputDesktop(0,false,0x0100);
      Require(desktop!=IntPtr.Zero);CloseDesktop(desktop);
      int pid=int.Parse(args[0]);
      using(var proc=Process.GetProcessById(pid)){
        Require(proc.SessionId==Process.GetCurrentProcess().SessionId);
        Require(String.Equals(proc.MainModule.FileName,args[1],StringComparison.OrdinalIgnoreCase));
        var h=proc.MainWindowHandle;
        Check(h,pid);
        var key=h.ToInt64()+"-"+proc.StartTime.ToFileTimeUtc();
        Require(args[2]=="first"||args[2]==key);
        Require(!Regex.IsMatch(proc.MainWindowTitle,"password|sign in|login|credential|密码|登录|支付|认证|验证码|账户|设置",RegexOptions.IgnoreCase));
        var action=args[3];
        string value=Encoding.UTF8.GetString(Convert.FromBase64String(Console.ReadLine()));
        if(action!="observe"){
          var control=GetDlgItem(h,int.Parse(args[4]));
          Check(control,pid);
          var name=new StringBuilder(256);GetClassName(control,name,256);
          string cls=name.ToString().ToLowerInvariant();
          bool edit=cls=="edit"||cls.StartsWith("windowsforms10.edit.");
          bool button=cls=="button"||cls.StartsWith("windowsforms10.button.");
          bool label=cls=="static"||cls.StartsWith("windowsforms10.static.");
          Require((edit&&(GetWindowLong(control,-16)&32)==0)||button||label);
          if(action=="fill"){
            Require(edit&&(GetWindowLong(control,-16)&2048)==0);
            var data=Marshal.StringToHGlobalUni(value);
            try{Require(Send(control,12,0,data)!=IntPtr.Zero);}finally{Marshal.FreeHGlobal(data);}
            Require(Read(control)==value);
          }else if(action=="click"){
            Require(button&&Read(control)==value);
            Send(control,245,0,IntPtr.Zero);
          }else Require(action=="expect"&&Read(control)==value);
          Thread.Sleep(120);
        }
        Check(h,pid);
        Rect r;Require(GetWindowRect(h,out r));
        Require(r.r-r.x<=4096&&r.b-r.y<=2160);
        using(var bmp=new Bitmap(r.r-r.x,r.b-r.y)){
          using(var g=Graphics.FromImage(bmp)){
            var dc=g.GetHdc();
            try{Require(PrintWindow(h,dc,2));}finally{g.ReleaseHdc(dc);}
          }
          bmp.Save(args[5],System.Drawing.Imaging.ImageFormat.Png);
        }
        Console.WriteLine(key);
        return 0;
      }
    }catch{return 1;}
  }
}
