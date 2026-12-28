// Composition WebView2 can apply WM_MOUSEWHEEL in discrete jumps even on a
// high-refresh display. Drive only the active wheel burst, without rendering
// React or keeping an idle frame loop alive.
export function installWheel(el:HTMLElement, smooth:boolean, font:number) {
  let frame=0, last=0, expected=0, position=0, target=0, speed=0, rate=0;
  const stop=()=>{
    cancelAnimationFrame(frame);
    frame=0;
    speed=0;
  };
  const step=(now:number)=>{
    frame=0;
    // A scrollbar, keyboard action or back-to-top may have moved the viewport.
    if(Math.abs(el.scrollTop-expected)>1){stop();return}
    const dt=Math.max(1,now-last);
    last=now;
    // Exact solution of a critically damped spring, in CSS pixels per ms.
    // It reaches the same point at 60 Hz and 170 Hz, including after a long frame.
    const gap=position-target;
    const b=speed+rate*gap;
    const decay=Math.exp(-rate*dt);
    position=target+(gap+b*dt)*decay;
    speed=(speed-rate*b*dt)*decay;
    const done=Math.abs(position-target)<0.35 && Math.abs(speed)<0.025;
    expected=done?target:position;
    el.scrollTop=expected;
    if(!done)frame=requestAnimationFrame(step);
  };
  const wheel=(event:WheelEvent)=>{
    if(event.ctrlKey||event.shiftKey||event.metaKey||event.altKey||
      event.defaultPrevented||!event.cancelable||!event.deltaY||
      Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
    const unit=event.deltaMode===1?font*1.5:event.deltaMode===2?el.clientHeight:1;
    const delta=event.deltaY*unit;
    event.preventDefault();
    if(!smooth){el.scrollTop+=delta;return}
    const top=el.scrollTop;
    if(!frame || Math.abs(top-expected)>1 || (target-position)*delta<0){
      stop();
      position=target=expected=top;
      last=performance.now();
    }
    // Small high-resolution wheel packets need less easing than full notches.
    rate=Math.abs(delta)<30?0.098:0.048;
    target=Math.min(Math.max(0,target+delta),Math.max(0,el.scrollHeight-el.clientHeight));
    if(!frame && target!==position)frame=requestAnimationFrame(step);
  };
  el.addEventListener("wheel",wheel,{passive:false});
  el.addEventListener("pointerdown",stop,true);
  el.addEventListener("keydown",stop,true);
  window.addEventListener("blur",stop);
  document.addEventListener("visibilitychange",stop);
  return ()=>{
    stop();
    el.removeEventListener("wheel",wheel);
    el.removeEventListener("pointerdown",stop,true);
    el.removeEventListener("keydown",stop,true);
    window.removeEventListener("blur",stop);
    document.removeEventListener("visibilitychange",stop);
  };
}
