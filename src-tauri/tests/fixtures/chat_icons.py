"""Safe test canvas. No file writes, system input, or access to other apps."""
import tkinter as tk
import sys
import random
app=tk.Tk()
app.title(sys.argv[1])
app.geometry('720x390+150+160')
app.attributes('-topmost',True)
random.seed(7801)
canvas=tk.Canvas(app,bg='white',highlightthickness=0)
canvas.pack(fill='both',expand=True)
def go(s):
 print('clicked',s,flush=True)
 draw()
def draw():
 canvas.delete('all')
 items=['search','plus','close','check','Preview','Cancel']
 random.shuffle(items)
 for i,s in enumerate(items):
  x=120+240*(i%3)+random.randint(-18,18)
  y=95+190*(i//3)+random.randint(-12,12)

  fg='white' if i%2 else 'black'
  bg='#132539' if i%2 else '#eeeeee'
  canvas.create_rectangle(x-98,y-57,x+98,y+57,fill=bg,outline=bg,tags=s)
  def line(*p):canvas.create_line(*p,width=4,fill=fg,tags=s)
  if s=='plus':line(x-18,y,x+18,y);line(x,y-18,x,y+18)
  elif s=='close':line(x-16,y-16,x+16,y+16);line(x+16,y-16,x-16,y+16)
  elif s=='check':line(x-18,y,x-6,y+12,x+18,y-13)
  elif s=='search':
   canvas.create_oval(x-19,y-19,x+8,y+8,width=4,outline=fg,tags=s)
   line(x+5,y+5,x+18,y+18)
  else:canvas.create_text(x,y,text=s,font=('Segoe UI',21),fill=fg,tags=s)
  canvas.tag_bind(s,'<Button-1>',lambda e,s=s:go(s))

draw()
app.after(900000,app.destroy)
app.mainloop()
