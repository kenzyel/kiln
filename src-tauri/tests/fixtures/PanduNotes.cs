// Offline test process. It only accepts events on its own controls, never OS input.
using System;
using System.Drawing;
using System.Windows.Forms;
using System.IO;
using System.Runtime.InteropServices;
class NoteButton:Button{ public void Open(){OnClick(EventArgs.Empty);} }
class PanduNotes {
 [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,int m,IntPtr w,IntPtr l);
 [STAThread] static void Main(){
  using(var form=new Form()){
   form.FormBorderStyle=FormBorderStyle.None;
   form.ClientSize=new Size(1280,720);
   form.BackColor=Color.FromArgb(24,32,54);
   form.Font=new Font("Segoe UI",28);
   NoteButton open=new NoteButton{Text="Buka Catatan",Bounds=new Rectangle(280,230,720,260),BackColor=Color.LightSkyBlue};
   TextBox box=new TextBox{Multiline=true,Bounds=new Rectangle(80,150,1120,500)};
   Label title=new Label{Text="Catatan",Bounds=new Rectangle(80,40,1120,80),ForeColor=Color.White};
   form.Controls.Add(open);
   bool opened=false, focused=false;
   open.Click+=(s,e)=>{opened=true;form.Controls.Remove(open);form.Controls.Add(title);form.Controls.Add(box);Console.WriteLine("OPEN");};
   box.MouseDown+=(s,e)=>{focused=true;title.Text="Catatan    |    Mengetik";Console.WriteLine("FOCUS");};
   box.TextChanged+=(s,e)=>Console.WriteLine("VALUE "+box.Text);
   form.CreateControl();
   var handle=form.Handle;
   while(true){
    var line=Console.ReadLine();if(line==null)return;
    string[] args=line.Split(' ');
    if(args[0]=="click"){
     int x=int.Parse(args[1]),y=int.Parse(args[2]);
     Control c=opened?(Control)box:open;
     if(c.Bounds.Contains(x,y)){
      IntPtr point=(IntPtr)(((y-c.Top)<<16)|(x-c.Left));
      if(!opened)open.Open();
      else { SendMessage(c.Handle,513,(IntPtr)1,point);SendMessage(c.Handle,514,IntPtr.Zero,point); }
     }
    }
    if(args[0]=="key"&&focused)SendMessage(box.Handle,258,(IntPtr)int.Parse(args[1]),IntPtr.Zero);
    if(args[0]=="capture"){
     using(var b=new Bitmap(1280,720)){
      using (var g=Graphics.FromImage(b))g.Clear(form.BackColor);
      foreach(Control c in form.Controls){
       var h=c.Handle;
       c.DrawToBitmap(b,c.Bounds);
      }
      b.Save("notes.png",System.Drawing.Imaging.ImageFormat.Png);
     }
    }
    Console.WriteLine("END "+(focused?"edit":opened?"notes":"launcher"));
   }
  }
 }
}
