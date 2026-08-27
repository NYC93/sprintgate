class MotionDetector {
  constructor(video, canvas, opts) {
    opts = opts || {};
    this.video = video; this.dc = canvas; this.dx = canvas.getContext('2d');
    this._ac = document.createElement('canvas'); this._ac.width=160; this._ac.height=120;
    this._ax = this._ac.getContext('2d',{willReadFrequently:true});
    this.pt = opts.pixelThreshold||25; this.mt = opts.motionThreshold||400;
    this.lx = opts.lineX||0.5; this.zh = opts.zoneHalf||0.10;
    this.onCrossing = opts.onCrossing||null; this.onMotion = opts.onMotion||null;
    this._prev = null; this._active = false; this._trig = false; this._raf = null; this._last = 0;
  }
  start()  { this._trig=false; this._prev=null; this._loop(); }
  stop()   { if(this._raf){cancelAnimationFrame(this._raf);this._raf=null;} }
  setActive(v) { this._active=v; if(v)this._trig=false; }
  setLineX(x)  { this.lx=Math.max(0.05,Math.min(0.95,x)); }
  setSensitivity(o) { if(o.pixelThreshold!==undefined)this.pt=o.pixelThreshold; if(o.motionThreshold!==undefined)this.mt=o.motionThreshold; if(o.zoneHalf!==undefined)this.zh=o.zoneHalf; }
  _loop() { this._raf=requestAnimationFrame(ts=>{ if(ts-this._last>=33){this._last=ts;this._proc();} this._loop(); }); }
  _proc() {
    var v=this.video; if(!v||v.readyState<2) return;
    this._ax.drawImage(v,0,0,160,120);
    var px; try{px=this._ax.getImageData(0,0,160,120).data;}catch(e){return;}
    var l=Math.max(0,Math.floor((this.lx-this.zh)*160));
    var r=Math.min(159,Math.floor((this.lx+this.zh)*160));
    var n=0;
    if(this._prev){
      for(var y=0;y<120;y++) for(var x=l;x<=r;x++){
        var i=(y*160+x)*4;
        if(Math.abs(px[i]-this._prev[i])+Math.abs(px[i+1]-this._prev[i+1])+Math.abs(px[i+2]-this._prev[i+2])>this.pt) n++;
      }
    }
    this._prev=new Uint8ClampedArray(px);
    if(this.onMotion)this.onMotion(n);
    this._draw(n);
    if(this._active&&!this._trig&&n>=this.mt){this._trig=true;this._active=false;if(this.onCrossing)this.onCrossing(n);}
  }
  _draw(n) {
    var dc=this.dc,dx=this.dx,dw=dc.width,dh=dc.height;
    dx.drawImage(this.video,0,0,dw,dh);
    var lx=Math.floor(this.lx*dw),zl=Math.floor((this.lx-this.zh)*dw),zr=Math.floor((this.lx+this.zh)*dw);
    dx.fillStyle=this._active?'rgba(255,78,0,0.13)':'rgba(255,255,255,0.06)'; dx.fillRect(zl,0,zr-zl,dh);
    var ab=n>=this.mt;
    dx.strokeStyle=this._trig?'#ff8c00':(this._active&&ab?'#ff1744':'#fff');
    dx.lineWidth=3;dx.setLineDash([12,6]);dx.beginPath();dx.moveTo(lx,0);dx.lineTo(lx,dh);dx.stroke();dx.setLineDash([]);
    dx.font='bold 13px monospace';dx.fillStyle='#fff';dx.textAlign='center';dx.fillText('🏁 FINISH',lx,20);
    dx.fillStyle=ab?'#ff1744':'#00e676';
    dx.fillRect(0,dh-6,Math.min(1,n/(this.mt*2))*dw,6);
  }
}
window.MotionDetector = MotionDetector;
