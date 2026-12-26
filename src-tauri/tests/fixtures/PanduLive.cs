using System;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
class PanduLive:Form{
 [System.Runtime.InteropServices.DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
 [System.Runtime.InteropServices.DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr h);
 static Stopwatch watch=Stopwatch.StartNew();
 static void Log(string value){Console.WriteLine(watch.ElapsedMilliseconds+" "+value);Console.Out.Flush();}
 [STAThread] static void Main(){
  Application.EnableVisualStyles();
  var f=new PanduLive{Text="Kiln • Catatan uji Pandu",BackColor=Color.FromArgb(21,30,47),WindowState=FormWindowState.Maximized,Font=new Font("Segoe UI",26)};
  var b=new Button{Text="Buka Catatan",BackColor=Color.LightSkyBlue,FlatStyle=FlatStyle.Flat};
  var box=new TextBox{Multiline=true,Visible=false};
  var title=new Label{Text="Klik tulisan ini sekali untuk memulai",TextAlign=ContentAlignment.MiddleCenter,ForeColor=Color.White};
  f.Controls.AddRange(new Control[]{title,b,box});
  Action layout=()=>{int w=f.ClientSize.Width,h=f.ClientSize.Height;
   title.SetBounds(0,15,w,h/6);b.SetBounds(w/5,h/4,3*w/5,h/2);box.SetBounds(w/10,h/5,4*w/5,h*3/5);};
  f.Resize+=(s,e)=>layout();
  f.Shown+=(s,e)=>{layout();f.TopMost=true;f.Activate();SetForegroundWindow(f.Handle);Log("READY "+Process.GetCurrentProcess().Id);};
  f.Activated+=(s,e)=>Log("ACTIVE");
  f.Deactivate+=(s,e)=>Log("BLUR");
  b.Click+=(s,e)=>{Log("OPEN");b.Visible=false;title.Text="Catatan";box.Visible=true;title.Focus();};
  box.MouseDown+=(s,e)=>{Log("FOCUS");title.Text="Catatan  |  Mengetik";};
  box.TextChanged+=(s,e)=>Log(box.Text=="halo"?"EXACT":"LEN "+box.Text.Length);
  bool ready=false;var timer=new Timer{Interval=100};Point last=Cursor.Position;
  timer.Tick+=(s,e)=>{if(!ready&&GetForegroundWindow()==f.Handle){Log("FRONT");ready=true;f.TopMost=false;title.Text="Uji Pandu • Lepaskan mouse";}Point p=Cursor.Position;if(p!=last && Form.ActiveForm==f){Log("MOVE "+p.X+" "+p.Y);last=p;} if(watch.ElapsedMilliseconds>210000)f.Close();};
  timer.Start();Application.Run(f);
 }
}
