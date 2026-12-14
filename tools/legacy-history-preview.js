/* Isolated illustrative MMR chart. Never writes or mixes in real history. */
function initHistoryPreview(){
  const root=document.getElementById("mmrPreview");
  if(!root)return;
  const svg=document.getElementById("historySvg"),plot=document.getElementById("historyPlot"),tip=document.getElementById("historyTooltip"),scrub=document.getElementById("historyScrubber"),detail=document.getElementById("historyDetail");
  const ns="http://www.w3.org/2000/svg",day=86400000;
  const offsets=[0,55,112,76,-35,-92,25,145,218,130,65,190,275,160,35,-65,95,230,320,185,70,155,285,390,250,105,-45,90,210,345,190,50,160,315,420,255,115,20,180,340,465,280,145,60,220,395,260,335];
  const base={10:1130,11:1430,13:1290};
  // Preview peak belongs to an actual sample in the generated range, never a fictional off-curve value.
  let demoPeakIndex=0;
  function demoPeakValue(){return fullPoints[demoPeakIndex]?.v??0;}
  let peakFull=false,customWindow=null,customTab="duration";
  const customLimits={minutes:1440,hours:720,days:3650,months:120,years:10};
  const customCount=document.getElementById("historyCustomCount"),customUnit=document.getElementById("historyCustomUnit"),customPanel=document.getElementById("historyCustomPanel"),customButton=document.getElementById("historyCustomButton"),customHint=document.getElementById("historyCustomHint");
  const customFrom=document.getElementById("historyCustomFrom"),customTo=document.getElementById("historyCustomTo");
  const dateText=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
  const today=new Date(),oldest=new Date(today);oldest.setFullYear(oldest.getFullYear()-10);
  customFrom.min=customTo.min=dateText(oldest);customFrom.max=customTo.max=dateText(today);
  customTo.value=dateText(today);const initialFrom=new Date(today);initialFrom.setMonth(initialFrom.getMonth()-3);customFrom.value=dateText(initialFrom);
  function setLimit(){customCount.max=customLimits[customUnit.value];customCount.value=Math.min(customLimits[customUnit.value],Math.max(1,Math.floor(Number(customCount.value)||1)));customHint.textContent="Maximum "+customLimits[customUnit.value]+" "+customUnit.value+" · preview data only.";}
  customUnit.addEventListener("change",setLimit);
  const closeCustom=()=>{customPanel.hidden=true;customButton.setAttribute("aria-expanded","false");};
  customButton.addEventListener("click",()=>{customPanel.hidden=!customPanel.hidden;customButton.setAttribute("aria-expanded",String(!customPanel.hidden));});
  document.getElementById("historyCustomClose").addEventListener("click",closeCustom);
  document.addEventListener("pointerdown",e=>{if(!customPanel.hidden&&!customPanel.contains(e.target)&&!customButton.contains(e.target))closeCustom();});
  customPanel.addEventListener("keydown",e=>{if(e.key==="Escape"){closeCustom();customButton.focus();}});
  function switchCustomTab(tab){customTab=tab;document.getElementById("historyCustomDurationPane").hidden=tab!=="duration";document.getElementById("historyCustomDatesPane").hidden=tab!=="dates";document.getElementById("historyCustomDurationTab").setAttribute("aria-selected",String(tab==="duration"));document.getElementById("historyCustomDatesTab").setAttribute("aria-selected",String(tab==="dates"));customHint.textContent=tab==="duration"?"Maximum "+customLimits[customUnit.value]+" "+customUnit.value+" · preview data only.":"Select any dates within the last 10 years · preview data.";}
  document.getElementById("historyCustomDurationTab").addEventListener("click",()=>switchCustomTab("duration"));
  document.getElementById("historyCustomDatesTab").addEventListener("click",()=>switchCustomTab("dates"));
  customPanel.querySelectorAll("[data-custom-preset]").forEach(btn=>btn.addEventListener("click",()=>{const months=Number(btn.dataset.customPreset);customUnit.value=months>=12?"years":"months";customCount.value=months>=12?months/12:months;setLimit();customPanel.querySelectorAll("[data-custom-preset]").forEach(b=>b.setAttribute("aria-pressed",String(b===btn)));}));
  function activateCustom(label){const before=rangeSnapshot();clearSelection();range="custom";root.querySelectorAll("[data-history-range]").forEach(b=>b.setAttribute("aria-pressed","false"));customButton.setAttribute("aria-pressed","true");customButton.textContent="Custom · "+label;zoom=1;viewStart=0;document.getElementById("historyResetZoom").hidden=true;closeCustom();draw(true);updateNavigator();animateRangeChange(before);}
  document.getElementById("historyCustomApply").addEventListener("click",()=>{
    if(customTab==="duration"){
      const unit=customUnit.value,n=Number(customCount.value);
      if(!Number.isInteger(n)||n<1||n>customLimits[unit]){customHint.textContent="Enter a whole number between 1 and "+customLimits[unit];return;}
      const end=Date.now(),start=new Date(end);
      if(unit==="minutes")start.setTime(end-n*60000);
      else if(unit==="hours")start.setTime(end-n*3600000);
      else if(unit==="days")start.setTime(end-n*86400000);
      else if(unit==="months")start.setMonth(start.getMonth()-n);
      else start.setFullYear(start.getFullYear()-n);
      customWindow={start:start.getTime(),end};activateCustom(n+({minutes:"min",hours:"h",days:"d",months:"mo",years:"y"}[unit]));return;
    }
    const start=new Date(customFrom.value+"T00:00:00"),finish=new Date(customTo.value+"T23:59:59.999"),now=Date.now(),limit=new Date(now);limit.setFullYear(limit.getFullYear()-10);
    if(!Number.isFinite(start.getTime())||!Number.isFinite(finish.getTime())||start>finish||start.getTime()<new Date(dateText(limit)+"T00:00:00").getTime()||start.getTime()>now||finish.getTime()-start.getTime()>10*366*86400000){customHint.textContent="Choose valid dates within the last 10 years.";return;}
    customWindow={start:start.getTime(),end:Math.min(now,finish.getTime())};activateCustom(customFrom.value.slice(0,7)+" – "+customTo.value.slice(0,7));
  });
  setLimit();
  let mode=11,range="7",points=[],fullPoints=[],viewStart=0,coords=[],active=0,width=0,height=0,marker,line,circle,comparisonSeries=[],comparisonMarkers=[],segmentLines=[],colors=true,ranks=true,compare=false,zoom=1;
  const signed=n=>(n>0?"+":"")+n;
  const changeDirection=n=>n>0?"gain":n<0?"loss":"flat";
  const demoRanks={10:[[1150,"GC I"],[1250,"GC II"],[1350,"GC III"]],11:[[1435,"GC I"],[1575,"GC II"],[1700,"GC III"]],13:[[1435,"GC I"],[1575,"GC II"],[1700,"GC III"]]};
  const demoRankTiers={"GC I":19,"GC II":20,"GC III":21};
  function makeRankZones(parent){
    const g=node("g",{"pointer-events":"none","aria-hidden":"true","class":"history-rank-icons"},parent);
    const badges=Array.from({length:3},()=>node("image",{width:32,height:32,opacity:".98"},g));
    return {g,badges};
  }
  function paintRankZones(z,min,max,l,r,t,b){
    z.g.setAttribute("visibility",ranks?"visible":"hidden");if(!ranks)return;
    const guides=demoRanks[mode],y=v=>b-(v-min)/(max-min||1)*(b-t);
    let previous=-Infinity;
    z.badges.forEach((el,i)=>{const [v,name]=guides[guides.length-1-i],yy=y(v),visible=v>min&&v<max&&yy-previous>=34;el.setAttribute("visibility",visible?"visible":"hidden");if(visible){previous=yy;const url=rankBadgeURL(demoRankTiers[name]);if(el.getAttribute("href")!==url)el.setAttribute("href",url);el.setAttribute("x",r-35);el.setAttribute("y",Math.max(t,Math.min(b-32,yy-16)));}});
  }
  function annotationPosition(x,y,w,h,above,l,r,t,b,occupied){
    const clamp=(n,a,b)=>Math.max(a,Math.min(Math.max(a,b),n));
    const candidates=[];
    for(const dy of (above?[-27,10,-48,31,-69,52]:[10,-27,31,-48,52,-69])){
      for(const dx of [0,-w*.65,w*.65,-w*1.25,w*1.25]){
        const box={x:clamp(x-w/2+dx,l+2,r-w-2),y:clamp(y+dy,t+2,b-h-2),w,h};
        const collides=occupied.some(o=>box.x<o.x+o.w+4&&box.x+box.w+4>o.x&&box.y<o.y+o.h+3&&box.y+box.h+3>o.y);
        if(!collides)candidates.push({...box,cost:Math.abs(box.x+w/2-x)+Math.abs(box.y-(y+(above?-27:10)))});
      }
    }
    candidates.sort((a,b)=>a.cost-b.cost);
    if(!candidates.length)return null;
    const result=candidates[0];occupied.push(result);return result;
  }
  function makePeakGuide(parent){
    const g=node("g",{"pointer-events":"none","aria-hidden":"true",visibility:"hidden"},parent);
    node("circle",{r:8,fill:"#e8b95b","fill-opacity":".17"},g);
    node("circle",{r:5,fill:"#f6c75f",stroke:"var(--panel)","stroke-width":"1.5"},g);
    return g;
  }
  function paintPeakGuide(guide,point,l,r,t,b){
    const inside=point&&point.x>=l-.01&&point.x<=r+.01&&point.y>=t-.01&&point.y<=b+.01;
    guide.setAttribute("visibility",inside?"visible":"hidden");
    if(inside)guide.setAttribute("transform","translate("+point.x+" "+point.y+")");
    const state=document.getElementById("historyLifetimeRange"),text=inside?"In view":"Outside view";
    if(state&&state.textContent!==text)state.textContent=text;
  }
  function makeMovingExtrema(parent){
    return ["HIGH","LOW"].map((kind,i)=>{const g=node("g",{"pointer-events":"none","class":"history-moving-extreme"},parent),glyph=node("path",{d:i?"M-4.8 -2.4 L4.8 -2.4 L0 4.8 Z":"M0 -4.8 L4.8 0 L0 4.8 L-4.8 0 Z",fill:i?"var(--panel)":"var(--history-line)",stroke:i?"var(--history-line)":"var(--bg)","stroke-width":i?1.8:1.5},g),tag=node("g",{},g),rect=node("rect",{height:18,rx:6,fill:"var(--panel)",stroke:"var(--history-line)","stroke-opacity":".32"},tag),text=node("text",{"text-anchor":"middle",fill:"var(--history-line)","font-size":10,"font-weight":650,y:12},tag);return {g,glyph,tag,rect,text,kind,position:null};});
  }
  function paintMovingExtrema(markers,targets,l,r,t,b,blend=1){
    const occupied=[];
    if(ranks)occupied.push({x:r-37,y:t,w:37,h:b-t});
    markers.forEach((m,i)=>{const q=targets[i];if(!q)return;const old=m.position||q,xx=old.x+(q.x-old.x)*blend,yy=old.y+(q.y-old.y)*blend,val=old.v+(q.v-old.v)*blend;m.position={x:xx,y:yy,v:val};
      const x=Math.max(l,Math.min(r,xx)),y=Math.max(t,Math.min(b,yy)),caption=m.kind+" · "+Math.round(val),w=Math.max(61,caption.length*5.8+14);
      const box=annotationPosition(x,y,w,18,!i,l,r,t,b,occupied);
      m.g.setAttribute("transform","translate("+x+" "+y+")");m.tag.setAttribute("visibility",box?"visible":"hidden");
      if(box){m.tag.setAttribute("transform","translate("+(box.x+w/2-x)+" "+(box.y-y)+")");m.rect.setAttribute("x",-w/2);m.rect.setAttribute("width",w);m.text.textContent=caption;}
    });
  }
  function extremaTargets(values,ys,xAt,first=0,last=values.length-1){
    let high=first,low=first;for(let i=first+1;i<=last;i++){if(values[i]>values[high])high=i;if(values[i]<values[low])low=i;}return [high,low].map(i=>({x:xAt(i),y:ys(i),v:values[i]}));
  }
  const compareColors={10:"#72b8f5",11:"#eebc62",13:"#a996fa"};
  const names={10:"1v1",11:"2v2",13:"3v3"};
  function seriesFor(m,span,count,now){return Array.from({length:count},(_,i)=>{const trend=170*Math.sin(i/Math.max(12,count/9)+m)+95*Math.sin(i/Math.max(5,count/33)+m*.6);const noise=22*Math.sin(i*1.73+m)+14*Math.cos(i*2.91+m*.4);const drift=135*i/Math.max(1,count-1);return {t:now-span*day+(i/Math.max(1,count-1))*span*day,v:Math.round(base[m]+trend+noise+drift)};});}
  function historyRenderIndices(data,first,last,budget,value){
    const count=last-first+1;
    if(count<=budget)return Array.from({length:count},(_,i)=>first+i);
    const buckets=Math.max(1,Math.floor((budget-2)/2)),result=[first];
    for(let k=0;k<buckets;k++){
      const a=first+1+Math.floor(k*(count-2)/buckets),b=first+Math.floor((k+1)*(count-2)/buckets);
      if(b<a)continue;
      let low=a,high=a;
      for(let i=a+1;i<=b;i++){if(value(data[i])<value(data[low]))low=i;if(value(data[i])>value(data[high]))high=i;}
      result.push(Math.min(low,high));if(low!==high)result.push(Math.max(low,high));
    }
    result.push(last);return result;
  }
  let historyQuality=1,historySlowFrames=0,historyFastFrames=0,historyLastPaint=0;
  function historyRenderBudget(pixelWidth){return Math.max(80,Math.floor(pixelWidth*2*historyQuality));}
  // Selection indices refer to the full dataset, never the rendered sample.
  let selection=null,selectionEnabled=false,selectionPointer=null,selectionFrameId=0,selectionShape=null,rangeAnimation=null;
  const selectionPanel=document.getElementById("historySelection"),selectionToggle=document.getElementById("historySelectRange"),selectionStart=document.getElementById("historySelectionStart"),selectionEnd=document.getElementById("historySelectionEnd"),selectionHint=document.getElementById("historySelectionHint"),selectionStats=document.getElementById("historySelectionStats");
  const selectionFields=["Start MMR","End MMR","Net change","Matches","Highest","Lowest","Average","Best streak","Worst streak","Duration"];
  const selectionValues=selectionFields.map(name=>{const box=document.createElement("div"),label=document.createElement("small"),value=document.createElement("strong");label.textContent=name;value.textContent="—";box.append(label,value);selectionStats.appendChild(box);return value;});
  function selectionSummary(data,a,b){
    const lo=Math.min(a,b),hi=Math.max(a,b),rows=data.slice(lo,hi+1),values=rows.map(p=>p.v);
    let up=0,down=0,best=0,worst=0;
    for(let i=1;i<values.length;i++){const d=values[i]-values[i-1];up=d>0?up+d:0;down=d<0?down+d:0;best=Math.max(best,up);worst=Math.min(worst,down);}
    return {first:values[0],last:values.at(-1),change:values.at(-1)-values[0],matches:hi-lo,high:Math.max(...values),low:Math.min(...values),average:Math.round(values.reduce((a,b)=>a+b,0)/values.length),best,worst,duration:rows.at(-1).t-rows[0].t};
  }
  function selectionDuration(ms){const minutes=Math.round(ms/60000),days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60),mins=minutes%60;return (days?days+"d ":"")+(hours?hours+"h ":"")+(mins||!days&&!hours?mins+"m":"");}
  function refreshSelection(){
    if(!selection||!selectionEnabled||!fullPoints.length){if(selectionShape)selectionShape.setAttribute("visibility","hidden");return;}
    const a=Math.min(...selection),b=Math.max(...selection),start=Math.round(viewStart*(fullPoints.length-points.length));
    selectionStart.max=selectionEnd.max=fullPoints.length-1;selectionStart.value=a;selectionEnd.value=b;
    const stats=selectionSummary(fullPoints,a,b);
    const values=[stats.first,stats.last,signed(stats.change),stats.matches,stats.high,stats.low,stats.average,signed(stats.best),signed(stats.worst),selectionDuration(stats.duration)];
    values.forEach((v,i)=>selectionValues[i].textContent=v);
    selectionHint.textContent=new Date(fullPoints[a].t).toLocaleString()+" – "+new Date(fullPoints[b].t).toLocaleString();
    if(!coords.length)return;
    if(!selectionShape||!selectionShape.isConnected){selectionShape=node("g",{"class":"history-range-shade","pointer-events":"none"});node("rect",{fill:"var(--history-line)","fill-opacity":".11"},selectionShape);for(let i=0;i<2;i++)node("line",{stroke:"var(--history-line)","stroke-width":"1.5","stroke-dasharray":"4 3"},selectionShape);}
    const left=Math.max(0,a-start),right=Math.min(points.length-1,b-start),visible=left<=right&&a<=start+points.length-1&&b>=start;
    selectionShape.setAttribute("visibility",visible?"visible":"hidden");if(!visible)return;
    const x1=coords[left].x,x2=coords[right].x,rect=selectionShape.children[0];
    for(const [k,v] of Object.entries({x:x1,y:13,width:Math.max(2,x2-x1),height:height-42}))rect.setAttribute(k,v);
    [x1,x2].forEach((x,i)=>{const l=selectionShape.children[i+1];l.setAttribute("x1",x);l.setAttribute("x2",x);l.setAttribute("y1",13);l.setAttribute("y2",height-29);});
  }
  function clearSelection(){selection=null;selectionEnabled=false;selectionPointer=null;cancelAnimationFrame(selectionFrameId);selectionFrameId=0;selectionToggle.setAttribute("aria-pressed","false");selectionPanel.hidden=true;plot.classList.remove("is-selecting");if(selectionShape)selectionShape.remove();selectionShape=null;}
  selectionToggle.addEventListener("click",()=>{if(selectionEnabled){clearSelection();return;}if(!points.length||zoomAnim||rangeAnimation)return;stopReplay();selectionEnabled=true;selectionToggle.setAttribute("aria-pressed","true");selectionPanel.hidden=false;plot.classList.add("is-selecting");const first=Math.round(viewStart*(fullPoints.length-points.length));selection=[first,first+points.length-1];refreshSelection();});
  document.getElementById("historySelectionClear").addEventListener("click",clearSelection);
  selectionStart.addEventListener("input",()=>{if(selection){selection=[Math.min(Number(selectionStart.value),Math.max(...selection)),Math.max(...selection)];refreshSelection();}});
  selectionEnd.addEventListener("input",()=>{if(selection){selection=[Math.min(...selection),Math.max(Number(selectionEnd.value),Math.min(...selection))];refreshSelection();}});
  document.getElementById("historySelectionZoom").addEventListener("click",()=>{if(!selection)return;const a=Math.min(...selection),b=Math.max(...selection),z=Math.max(1,Math.min(64,fullPoints.length/Math.max(3,b-a+1)));const n=Math.min(fullPoints.length,Math.max(3,Math.ceil(fullPoints.length/z)));setZoom(z,undefined,n===fullPoints.length?0:Math.max(0,Math.min(1,((a+b)/2-(n-1)/2)/(fullPoints.length-n))));});
  function selectAt(e){const rect=svg.getBoundingClientRect(),x=(e.clientX-rect.left)*width/Math.max(1,rect.width);return Math.round(viewStart*(fullPoints.length-points.length))+nearestHistoryIndex(x);}
  svg.addEventListener("pointerdown",e=>{if(!selectionEnabled||zoomAnim||rangeAnimation||!coords.length||!e.isPrimary)return;e.preventDefault();e.stopImmediatePropagation();selectionPointer=e.pointerId;const idx=selectAt(e),old=selection;let anchor=idx;if(old&&old[0]!==old[1]){const edge=coords[0].x,step=(coords.at(-1).x-edge)/Math.max(1,coords.length-1),tolerance=Math.max(1,12/Math.max(1,step));if(Math.abs(idx-old[0])<=tolerance)anchor=old[1];else if(Math.abs(idx-old[1])<=tolerance)anchor=old[0];}selection=[anchor,idx];svg.setPointerCapture(e.pointerId);refreshSelection();},true);
  svg.addEventListener("pointermove",e=>{if(selectionPointer!==e.pointerId)return;e.preventDefault();e.stopImmediatePropagation();selection[1]=selectAt(e);if(!selectionFrameId)selectionFrameId=requestAnimationFrame(()=>{selectionFrameId=0;refreshSelection();});},true);
  for(const name of ["pointerup","pointercancel","lostpointercapture"])svg.addEventListener(name,e=>{if(selectionPointer!==e.pointerId)return;selectionPointer=null;cancelAnimationFrame(selectionFrameId);selectionFrameId=0;refreshSelection();});
  function timeOfDayStats(data){
    const groups=Array.from({length:4},(_,i)=>({label:["12 AM – 6 AM","6 AM – 12 PM","12 PM – 6 PM","6 PM – 12 AM"][i],count:0,net:0}));
    for(let i=1;i<data.length;i++){const g=groups[Math.floor(new Date(data[i].t).getHours()/6)];g.count++;g.net+=data[i].v-data[i-1].v;}
    return groups.map(g=>({...g,average:g.count?g.net/g.count:null}));
  }
  function refreshTimeAnalysis(){
    const rows=document.getElementById("historyTimeRows"),best=document.getElementById("historyTimeBest"),groups=timeOfDayStats(points);
    const winner=groups.filter(g=>g.count).sort((a,b)=>b.average-a.average)[0];
    best.textContent=winner?"Best average change: "+winner.label+" · "+signed(Number(winner.average.toFixed(1)))+" MMR/match":"Not enough matches";
    rows.replaceChildren(...groups.map(g=>{const row=createElement("div","history-time-row");row.append(createElement("span","",g.label),createElement("span","",g.count+" matches"),createElement("strong","",g.count?signed(g.net)+" MMR":"—"),createElement("small","",g.average===null?"—":signed(Number(g.average.toFixed(1)))+"/match"));return row;}));
  }
  function extraStats(){refreshTimeAnalysis();
    const now=Date.now(),today=seriesFor(mode,1,12,now),week=seriesFor(mode,7,20,now),session=today.slice(-5),vals=points.map(p=>p.v),changes=vals.slice(1).map((v,i)=>v-vals[i]);
    const data={historyToday:signed(today.at(-1).v-today[0].v),historyWeek:signed(week.at(-1).v-week[0].v),historySession:signed(session.at(-1).v-session[0].v),historyGain:signed(Math.max(0,...changes)),historyLoss:signed(Math.min(0,...changes)),historyLow:Math.min(...vals)};
    Object.entries(data).forEach(([id,v])=>document.getElementById(id).textContent=v);
  }
  function node(tag,attrs,parent=svg){const n=document.createElementNS(ns,tag);Object.entries(attrs).forEach(([k,v])=>n.setAttribute(k,v));parent.appendChild(n);return n;}
  function label(x,y,t,anchor="start"){const n=node("text",{x,y,fill:"var(--muted)","font-size":"11","text-anchor":anchor});n.textContent=t;return n;}
  let replayFrame=0,replayStart=0,replayDuration=1800,replaying=false,pausedAt=0,animationClip=null,miniStart=0,playbackProgress=0,lastReplayTime=0,clipRect=null,miniProgressEl=null,miniLineEl=null,miniDotsEl=null,animatedCounter=0,selectionFrame=0;
  const replayStatus=document.getElementById("historyReplayStatus"),playPause=document.getElementById("historyPlayPause"),speedControl=document.getElementById("historySpeed");
  const motionReduced=document.documentElement.classList.contains("debug-safe")?{matches:true}:window.matchMedia("(prefers-reduced-motion: reduce)");


  const playGlyph=[[7,5,12.5,8.5,12.5,15.5,7,19],[12.5,8.5,18,12,18,12,12.5,15.5]];
  const pauseGlyph=[[7,5,11,5,11,19,7,19],[13,5,17,5,17,19,13,19]];
  const morphPath=playPause.querySelector("[data-playback-morph]");
  let playbackMorphFrame=0,playbackMorphProgress=0,playbackMorphTarget=0,playbackMorphTime=0;
  function paintPlaybackGlyph(p){
    p=Math.max(0,Math.min(1,p));playbackMorphProgress=p;
    if(p===0){morphPath.setAttribute("d","M7 5 L18 12 L7 19 Z");return;}
    if(p===1){morphPath.setAttribute("d","M7 5 H11 V19 H7 Z M13 5 H17 V19 H13 Z");return;}
    morphPath.setAttribute("d",playGlyph.map((part,i)=>{const v=part.map((n,k)=>(n+(pauseGlyph[i][k]-n)*p).toFixed(3));return "M"+v[0]+" "+v[1]+" L"+v[2]+" "+v[3]+" L"+v[4]+" "+v[5]+" L"+v[6]+" "+v[7]+" Z";}).join(" "));
  }
  function playbackMorphTick(now){
    playbackMorphFrame=0;
    const dt=Math.max(0,Math.min(40,now-playbackMorphTime));playbackMorphTime=now;
    const delta=playbackMorphTarget-playbackMorphProgress;
    // Keep a single clock when the direction changes; never reset geometry or position.
    const step=Math.max(.003,dt/300);
    paintPlaybackGlyph(Math.abs(delta)<=step?playbackMorphTarget:playbackMorphProgress+Math.sign(delta)*step);
    if(playbackMorphProgress!==playbackMorphTarget)playbackMorphFrame=requestAnimationFrame(playbackMorphTick);
  }
  function setPlayState(playing){
    playPause.classList.toggle("is-playing",playing);
    playPause.setAttribute("aria-label",playing?"Pause history":pausedAt?"Resume history":"Play history");
    playbackMorphTarget=playing?1:0;
    if(motionReduced.matches){cancelAnimationFrame(playbackMorphFrame);playbackMorphFrame=0;paintPlaybackGlyph(playbackMorphTarget);return;}
    if(!playbackMorphFrame&&playbackMorphProgress!==playbackMorphTarget){playbackMorphTime=performance.now();playbackMorphFrame=requestAnimationFrame(playbackMorphTick);}
  }
  const baseDuration=()=>range==="1"?2400:range==="7"?3000:range==="30"?3600:4400;
  playbackMorphTick=rlPerf.wrap("Playback button morph",playbackMorphTick);
  let counterTarget=null;
  function displayMMR(value){
    const el=document.getElementById("historyCurrent"),target=Math.round(value);
    if(animatedCounter&&counterTarget===target)return;
    cancelAnimationFrame(animatedCounter);
    animatedCounter=0;
    counterTarget=target;
    const from=Number(el.textContent.replace(/,/g,""));
    if(motionReduced.matches||!Number.isFinite(from)||from===target){
      el.textContent=target;
      return;
    }
    const started=performance.now();
    function tick(t){
      const p=clamp01((t-started)/230);
      const text=String(Math.round(from+(target-from)*(1-Math.pow(1-p,3))));
      if(el.textContent!==text)el.textContent=text;
      animatedCounter=p<1?requestAnimationFrame(tick):0;
    }
    animatedCounter=requestAnimationFrame(tick);
  }
  function clearReplayVisuals(){svg.querySelectorAll("[data-history-animated]").forEach(n=>n.removeAttribute("clip-path"));if(animationClip){animationClip.remove();animationClip=null;}clipRect=null;if(miniLineEl)miniLineEl.style.clipPath="";if(miniDotsEl)miniDotsEl.style.clipPath="";if(miniProgressEl)miniProgressEl.style.width="100%";}
  function stopReplay(){cancelAnimationFrame(replayFrame);replaying=false;pausedAt=0;playbackProgress=0;clearReplayVisuals();setPlayState(false);replayStatus.textContent="Ready";}
  let replayVertices=[],miniScale=[0,1];
  function pointOnRenderedLine(vertices,x){
    if(!vertices.length)return null;
    if(x<=vertices[0].x)return vertices[0];if(x>=vertices.at(-1).x)return vertices.at(-1);
    let lo=0,hi=vertices.length-1;
    while(hi-lo>1){const m=(lo+hi)>>1;if(vertices[m].x<=x)lo=m;else hi=m;}
    const a=vertices[lo],b=vertices[hi],f=(x-a.x)/(b.x-a.x||1);
    return {x,y:a.y+(b.y-a.y)*f};
  }
  function updateMiniCursor(index){
    const halo=document.getElementById("historyMiniHalo");if(!halo||!fullPoints.length)return;
    const i=Math.max(0,Math.min(fullPoints.length-1,index)),a=Math.floor(i),b=Math.min(fullPoints.length-1,a+1),v=fullPoints[a].v+(fullPoints[b].v-fullPoints[a].v)*(i-a);
    halo.setAttribute("cx",(width*i/Math.max(1,fullPoints.length-1)).toFixed(2));halo.setAttribute("cy",(49-(v-miniScale[0])/miniScale[1]*42).toFixed(2));
  }
  function applyReplayProgress(){
    const p=Math.min(1,Math.max(0,playbackProgress)),eased=p*p*(3-2*p);
    if(!coords.length)return;
    const index=eased*(points.length-1),x=coords[0].x+(coords.at(-1).x-coords[0].x)*eased;
    if(clipRect)clipRect.setAttribute("width",x);
    const start=Math.round(viewStart*(fullPoints.length-points.length)),fullIndex=start+index,percent=100*fullIndex/Math.max(1,fullPoints.length-1);
    if(miniProgressEl)miniProgressEl.style.width=percent+"%";
    const inset="inset(0 "+(100-percent)+"% 0 0)";if(miniLineEl)miniLineEl.style.clipPath=inset;if(miniDotsEl)miniDotsEl.style.clipPath=inset;
    show(Math.min(points.length-1,Math.floor(index)),false,true);
    const pos=pointOnRenderedLine(replayVertices,x);if(pos){line.setAttribute("x1",pos.x);line.setAttribute("x2",pos.x);circle.setAttribute("cx",pos.x);circle.setAttribute("cy",pos.y);}
    for(const item of comparisonMarkers){const q=pointOnRenderedLine(item.replayVertices||[],x);if(q){item.dot.setAttribute("cx",q.x);item.dot.setAttribute("cy",q.y);}}
    updateMiniCursor(fullIndex);
    if(zoom===1)document.getElementById("historyMiniWindow")?.style.setProperty("--history-cursor",percent+"%");
    document.getElementById("historyCurrent").textContent=points[active].v;replayStatus.textContent=Math.round(p*100)+"%";
  }
  function replayTick(now){if(!replaying)return;const elapsed=Math.min(.08,Math.max(0,(now-lastReplayTime)/1000));lastReplayTime=now;playbackProgress=Math.min(1,playbackProgress+elapsed*1000*Number(speedControl.value)/baseDuration());applyReplayProgress();if(playbackProgress<1)replayFrame=requestAnimationFrame(replayTick);else{replaying=false;pausedAt=0;setPlayState(false);replayStatus.textContent="Finished";clearReplayVisuals();const dot=document.getElementById("historyMiniHalo");if(dot&&!motionReduced.matches){dot.classList.remove("history-finish-pulse");void dot.getBoundingClientRect();dot.classList.add("history-finish-pulse");}}}
  replayTick=rlPerf.wrap("History playback",replayTick);
  function replay(){rlPerf.begin("History playback",baseDuration()/Math.max(.5,Number(speedControl.value))+200);if(rangeAnimation){cancelRangeAnimation();renderViewport();}if(zoomAnim){const destination=zoomAnim;zoom=destination.targetZoom;viewStart=destination.targetStart;renderViewport();}stopReplay();if(!coords.length)return;if(motionReduced.matches){show(points.length-1);return;}playbackProgress=0;pausedAt=0;const defs=svg.querySelector("defs");animationClip=node("clipPath",{id:"historyReplayClip"},defs);clipRect=node("rect",{x:0,y:0,width:0,height:height},animationClip);miniProgressEl=document.getElementById("historyMiniProgress");miniLineEl=document.getElementById("historyMiniLine");miniDotsEl=document.getElementById("historyMiniDots");svg.querySelectorAll("[data-history-animated]").forEach(n=>n.setAttribute("clip-path","url(#historyReplayClip)"));replaying=true;setPlayState(true);lastReplayTime=performance.now();applyReplayProgress();replayFrame=requestAnimationFrame(replayTick);}
  document.getElementById("historyReplay").addEventListener("click",replay);
  playPause.addEventListener("click",()=>{if(replaying){cancelAnimationFrame(replayFrame);replaying=false;pausedAt=1;setPlayState(false);replayStatus.textContent="Paused";}else if(pausedAt){pausedAt=0;replaying=true;lastReplayTime=performance.now();setPlayState(true);replayFrame=requestAnimationFrame(replayTick);}else replay();});
  speedControl.addEventListener("change",()=>{replayDuration=baseDuration()/Number(speedControl.value);});
  const speedToggle=document.getElementById("historySpeedToggle"),speedOptions=document.getElementById("historySpeedOptions");
  speedToggle.addEventListener("click",()=>{const expanded=speedToggle.getAttribute("aria-expanded")==="true";speedToggle.setAttribute("aria-expanded",String(!expanded));speedToggle.classList.toggle("expanded",!expanded);});
  speedOptions.querySelectorAll("[data-speed]").forEach(btn=>btn.addEventListener("click",()=>{speedControl.value=btn.dataset.speed;speedToggle.firstChild.textContent=btn.textContent+" ";speedOptions.querySelectorAll("[data-speed]").forEach(b=>{const on=b===btn;b.classList.toggle("selected",on);b.setAttribute("aria-pressed",String(on));});speedControl.dispatchEvent(new Event("change",{bubbles:true}));speedToggle.setAttribute("aria-expanded","false");speedToggle.classList.remove("expanded");}));
  document.addEventListener("pointerdown",e=>{if(!e.target.closest(".history-speed-control")){speedToggle.setAttribute("aria-expanded","false");speedToggle.classList.remove("expanded");}});

  function makePoints(){
    const now=range==="custom"&&customWindow?customWindow.end:Date.now(),span=range==="custom"&&customWindow?Math.max(1/1440,(customWindow.end-customWindow.start)/day):range==="all"?60:Number(range),count=range==="1"?24:range==="7"?140:range==="30"?480:range==="all"?1800:Math.min(1800,Math.max(24,Math.round(span*16)));
    fullPoints=seriesFor(mode,span,count,now);demoPeakIndex=fullPoints.reduce((best,p,i)=>p.v>fullPoints[best].v?i:best,0);return visiblePoints();
  }
  function visiblePoints(){const n=Math.max(3,Math.ceil(fullPoints.length/zoom)),start=Math.round(viewStart*(fullPoints.length-n));return fullPoints.slice(start,start+n);}
  let lastPulseIndex=-1,tipCacheKey="",tipTitle=null,tipRows=[],lastHighlightedSegment=null;const historyDateFormatter=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  function show(i,hover=false,fromReplay=false){
    active=Math.max(0,Math.min(coords.length-1,i));if(!coords.length)return;
    const p=points[active],c=coords[active],delta=active?p.v-points[active-1].v:0;
    line.setAttribute("x1",c.x);line.setAttribute("x2",c.x);circle.setAttribute("cx",c.x);circle.setAttribute("cy",c.y);if(!fromReplay&&!motionReduced.matches&&active!==lastPulseIndex){lastPulseIndex=active;if(circle.animate){circle.getAnimations().forEach(a=>a.cancel());circle.animate([{opacity:.55},{opacity:1}],{duration:160,easing:"ease-out"});}}
    const movement=active?p.v-points[active-1].v:0;
    circle.setAttribute("fill",colors&&!compare?(movement>0?"var(--history-gain)":movement<0?"var(--history-loss)":"var(--history-line)"):"var(--history-line)");
    marker.setAttribute("visibility","visible");scrub.value=active;const miniIndicator=document.getElementById("historyMiniWindow");if(miniIndicator&&zoom===1)miniIndicator.style.setProperty("--history-cursor",(active/Math.max(1,points.length-1)*100)+"%");const miniHalo=document.getElementById("historyMiniHalo");const fullIndex=Math.max(0,Math.round(viewStart*(fullPoints.length-points.length)))+active;updateMiniCursor(fullIndex);
    if(lastHighlightedSegment)lastHighlightedSegment.setAttribute("stroke-width","3");lastHighlightedSegment=hover?segmentLines[active-1]?.line:null;if(lastHighlightedSegment)lastHighlightedSegment.setAttribute("stroke-width","3.7");
    const stamp=historyDateFormatter.format(new Date(p.t));
    detail.textContent=stamp+" · "+p.v+" MMR"+(active?" · "+(delta>0?"+":"")+delta:"");
    const entries=compare?[{m:mode,points},...comparisonSeries].sort((a,b)=>a.m-b.m):[{m:mode,points}];
    if(hover){
      const key=entries.map(e=>e.m).join("|");
      if(key!==tipCacheKey||!tipTitle||!tipTitle.isConnected){
        tipCacheKey=key;tip.replaceChildren();tipTitle=document.createElement("div");tipTitle.style.opacity=".75";tipTitle.style.marginBottom="5px";tip.appendChild(tipTitle);
        tipRows=entries.map(entry=>{const row=document.createElement("div"),badge=document.createElement("span"),deltaBadge=document.createElement("span");row.style.color=entry.m===mode?"var(--history-line)":compareColors[entry.m];deltaBadge.className="history-change-badge";row.append(badge,deltaBadge);tip.appendChild(row);return {badge,deltaBadge};});
      }
      tipTitle.textContent=stamp;
      entries.forEach((entry,i)=>{const value=entry.points[active].v,movement=active?value-entry.points[active-1].v:0,{badge,deltaBadge}=tipRows[i];badge.textContent=names[entry.m]+" · "+value+" MMR";deltaBadge.hidden=!active;deltaBadge.dataset.direction=changeDirection(movement);deltaBadge.textContent=" "+(movement>0?"▲ ":movement<0?"▼ ":"• ")+signed(movement);});
    }
    for(const item of comparisonMarkers){item.dot.setAttribute("cx",c.x);item.dot.setAttribute("cy",item.y(item.series.points[active].v));}
    if(compare)detail.textContent=stamp+" · "+entries.map(e=>names[e.m]+" "+e.points[active].v).join(" / ");
    tip.hidden=!hover;
    if(hover){const half=Math.min(width/2,tip.offsetWidth/2+4);tip.style.left=Math.max(half,Math.min(width-half,c.x))+"px";tip.style.top=Math.max(tip.offsetHeight+5,c.y-10)+"px";}
  }
  function rangeSnapshot(){
    if(rangeAnimation)return rangeAnimation.snapshot;
    if(!coords.length||width<100||height<100)return null;
    const l=44,r=13,t=13,b=height-29;
    const values=points.map(p=>p.v),minY=coords.reduce((n,p)=>Math.min(n,p.y),Infinity),maxY=coords.reduce((n,p)=>Math.max(n,p.y),-Infinity);
    const scale=values.reduce((a,v,i)=>v>values[a]?i:a,0),low=values.reduce((a,v,i)=>v<values[a]?i:a,0);
    const dy=coords[low].y-coords[scale].y,per=dy>0?(values[scale]-values[low])/dy:1;
    const max=values[scale]+(minY-t)*per,min=values[low]-(b-maxY)*per;
    return {width,height,series:[{m:mode,ys:coords.map(p=>p.y),values},...comparisonSeries.map(row=>({m:row.m,ys:row.points.map(p=>b-(p.v-min)/(max-min||1)*(b-t)),values:row.points.map(p=>p.v)}))],min,max,times:points.map(p=>p.t)};
  }
  function cancelRangeAnimation(){if(!rangeAnimation)return;cancelAnimationFrame(rangeAnimation.frame);if(rangeAnimation.mini&&rangeAnimation.miniTarget)rangeAnimation.mini.setAttribute("d",rangeAnimation.miniTarget);if(rangeAnimation.miniDots)rangeAnimation.miniDots.style.visibility="";rangeAnimation.layer.remove();rangeAnimation.originals.forEach(([el,v])=>{if(v===null)el.removeAttribute("visibility");else el.setAttribute("visibility",v);});rangeAnimation=null;}
  function animateRangeChange(before){
    rlPerf.begin("History range morph",500);
    if(!before||motionReduced.matches||!coords.length)return;
    const after=rangeSnapshot();if(!after)return;
    const l=44,r=13,t=13,b=height-29,w=width-l-r;
    const layer=node("g",{"pointer-events":"none","aria-hidden":"true"}),originals=[...svg.children].filter(el=>el!==layer&&el.tagName.toLowerCase()!=="defs").map(el=>[el,el.getAttribute("visibility")]);
    originals.forEach(([el])=>el.setAttribute("visibility","hidden"));
    const defs=node("defs",{},layer),clip=node("clipPath",{id:"historyRangeMorphClip"},defs);node("rect",{x:l,y:t,width:w,height:b-t},clip);
    const transitionZones=makeRankZones(layer);
    const grids=Array.from({length:5},(_,i)=>{const yy=t+(b-t)*i/4;node("line",{x1:l,x2:width-r,y1:yy,y2:yy,stroke:"var(--border)","stroke-dasharray":"3 5"},layer);return node("text",{x:l-7,y:yy+4,fill:"var(--muted)","font-size":"11","text-anchor":"end"},layer);});
    const area=node("g",{"clip-path":"url(#historyRangeMorphClip)"},layer),fill=node("path",{fill:"url(#historyArea)"},area);
    const paths=after.series.map(row=>node("path",{fill:"none",stroke:row.m===mode?"var(--history-line)":compareColors[row.m],"stroke-width":row.m===mode?(colors&&!compare?"3.5":"2.3"):"1.7","stroke-linejoin":"round","stroke-linecap":"round",...(row.m===mode?{}:{"stroke-dasharray":"5 3"})},area));
    const transitionExtrema=makeMovingExtrema(layer);
    const labels=Array.from({length:5},(_,i)=>node("text",{x:l+w*i/4,y:height-8,fill:"var(--muted)","font-size":"11","text-anchor":i===0?"start":i===4?"end":"middle"},layer));
    const mix=(a,b,p)=>a+(b-a)*p,sample=(arr,f)=>{const k=f*(arr.length-1),i=Math.floor(k);return mix(arr[i],arr[Math.min(arr.length-1,i+1)],k-i);};
    const n=Math.max(24,Math.min(900,Math.floor(w*1.5))),started=performance.now();
    const current={width,height,series:[],min:before.min,max:before.max,times:before.times.slice()};
    const mini=document.getElementById("historyMiniLine"),miniTarget=mini?.getAttribute("d"),miniDots=document.getElementById("historyMiniDots");
    // Minimap uses the full-range values with independently normalized height.
    function miniPath(values){const lo=Math.min(...values),hi=Math.max(...values),span=Math.max(1,hi-lo);return Array.from({length:n},(_,i)=>49-(sample(values,i/(n-1))-lo)/span*42);}
    const oldMini=miniPath(before.series[0].values),newMini=miniPath(after.series[0].values);
    if(miniDots)miniDots.style.visibility="hidden";
    const oldNumber=before.series[0].values.at(-1),newNumber=after.series[0].values.at(-1);
    function tick(now){
      if(!rangeAnimation||rangeAnimation.layer!==layer)return;
      const p=Math.max(0,Math.min(1,(now-started)/460)),e=p*p*(3-2*p);
      current.min=mix(before.min,after.min,e);current.max=mix(before.max,after.max,e);
      current.times=Array.from({length:5},(_,i)=>mix(sample(before.times,i/4),sample(after.times,i/4),e));
      current.series=after.series.map((row,k)=>{const old=before.series.find(x=>x.m===row.m)||before.series[0],ys=[],values=[];let d="";
        for(let i=0;i<n;i++){const f=i/(n-1),yy=mix(sample(old.ys,f)*height/before.height,sample(row.ys,f),e);ys.push(yy);values.push(mix(sample(old.values,f),sample(row.values,f),e));d+=(i?"L":"M")+(l+w*f).toFixed(1)+" "+yy.toFixed(1)+" ";}
        paths[k].setAttribute("d",d);if(k===0)fill.setAttribute("d",d+"L"+(width-r)+" "+b+" L"+l+" "+b+" Z");return {m:row.m,ys,values};});
      paintRankZones(transitionZones,current.min,current.max,l,width-r,t,b);
      const prior=extremaTargets(before.series[0].values,i=>before.series[0].ys[i]*height/before.height,i=>l+w*i/Math.max(1,before.series[0].values.length-1));
      const next=extremaTargets(after.series[0].values,i=>after.series[0].ys[i],i=>l+w*i/Math.max(1,after.series[0].values.length-1));
      paintMovingExtrema(transitionExtrema,prior.map((q,i)=>({x:mix(q.x,next[i].x,e),y:mix(q.y,next[i].y,e),v:mix(q.v,next[i].v,e)})),l,width-r,t,b);
      grids.forEach((el,i)=>el.textContent=Math.round(mix(current.max,current.min,i/4)));
      labels.forEach((el,i)=>el.textContent=new Date(current.times[i]).toLocaleDateString(undefined,{month:"short",day:"numeric"}));
      if(mini)mini.setAttribute("d",oldMini.map((y,i)=>(i?"L":"M")+(width*i/(n-1)).toFixed(1)+" "+mix(y,newMini[i],e).toFixed(1)).join(" "));
      document.getElementById("historyCurrent").textContent=Math.round(mix(oldNumber,newNumber,e));
      if(p<1)rangeAnimation.frame=requestAnimationFrame(tick);
      else{cancelRangeAnimation();if(mini&&miniTarget)mini.setAttribute("d",miniTarget);if(miniDots)miniDots.style.visibility="";document.getElementById("historyCurrent").textContent=after.series[0].values.at(-1);}
    }
    rangeAnimation={layer,originals,snapshot:current,frame:0,mini,miniTarget,miniDots};tick(started);
  }
  function draw(reset=false){if(rangeAnimation)cancelRangeAnimation();
    if(zoomAnim){cancelAnimationFrame(zoomFrame);zoomAnim=null;}
    if(reset)stopReplay();
    width=Math.floor(plot.clientWidth);height=Math.floor(svg.clientHeight);if(width<100||height<100)return;
    if(reset||!fullPoints.length)points=makePoints();else points=visiblePoints();
    const vals=points.map(p=>p.v),first=vals[0],last=vals[vals.length-1],delta=last-first;
    document.getElementById("historyCurrent").textContent=last;
    const d=document.getElementById("historyDelta");d.textContent=(delta>0?"+":"")+delta;d.dataset.direction=delta>0?"up":delta<0?"down":"flat";
    document.getElementById("historyPeak").textContent=Math.max(...vals);
    segmentLines=[];svg.replaceChildren();svg.setAttribute("viewBox","0 0 "+width+" "+height);
    const l=44,r=13,t=13,b=height-29;
    const span=range==="custom"&&customWindow?Math.max(1/1440,(customWindow.end-customWindow.start)/day):range==="all"?60:Number(range),count=range==="1"?24:range==="7"?140:range==="30"?480:range==="all"?1800:Math.min(1800,Math.max(24,Math.round(span*16))),now=points.at(-1).t;
    const others=compare?[10,11,13].filter(m=>m!==mode).map(m=>{const all=seriesFor(m,span,count,fullPoints.at(-1).t),start=Math.round(viewStart*(all.length-points.length));return {m,points:all.slice(start,start+points.length)};}):[];
    comparisonSeries=others;comparisonMarkers=[];
    const allVals=vals.concat(others.flatMap(s=>s.points.map(p=>p.v)));
    const lifetime=demoPeakValue(),gap=Math.max(0,lifetime-last);
    document.getElementById("historyLifetimeValue").textContent=lifetime.toLocaleString()+" MMR · demo";
    document.getElementById("historyLifetimeGap").textContent=gap?("↑ "+gap.toLocaleString()+" MMR to peak"):"At all-time peak!";
    const low=peakFull?0:Math.min(...allVals)-15,high=Math.max(...allVals,peakFull?lifetime:-Infinity)+15;
    const rawStep=(high-low)/4, magnitude=10**Math.floor(Math.log10(rawStep));
    const step=([1,2,2.5,5,10].find(n=>n*magnitude>=rawStep)||10)*magnitude;
    const min=Math.floor(low/step)*step,max=Math.ceil(high/step)*step;
    extraStats();
    // Recovery from the latest significant local drawdown, using only visible preview points.
    const peakSoFar=vals.reduce((acc,v,i)=>{acc.push(i?Math.max(acc[i-1],v):v);return acc;},[]);
    let trough=-1,drawdown=0;
    for(let i=1;i<vals.length;i++){const drop=peakSoFar[i]-vals[i];if(drop>=60&&drop>=drawdown){drawdown=drop;trough=i;}}
    const recovery=document.getElementById("historyRecovery");
    if(trough<0){recovery.textContent="Recovery: no major drop in this period · demo";}
    else{let priorPeak=vals[0];for(let i=0;i<=trough;i++)priorPeak=Math.max(priorPeak,vals[i]);
      const recovered=Math.max(0,Math.min(priorPeak-vals[trough],last-vals[trough])),total=priorPeak-vals[trough];
      recovery.textContent="↗ Recovery: +"+recovered+" / "+total+" MMR ("+Math.round(100*recovered/total)+"%) · demo";
    }
    const legend=document.getElementById("historyLegend");legend.hidden=!compare;legend.replaceChildren();
    if(compare)[mode,...others.map(s=>s.m)].forEach(m=>{const el=document.createElement("span");el.textContent="● "+names[m];el.style.color=m===mode?"var(--history-line)":compareColors[m];legend.appendChild(el);});
    const x=i=>l+(width-l-r)*i/(points.length-1),y=v=>b-(v-min)/(max-min)*(b-t);
    const defs=node("defs",{}),gradient=node("linearGradient",{id:"historyArea",x1:"0",x2:"0",y1:"0",y2:"1"},defs);
    node("stop",{offset:"0%","stop-color":"var(--history-line)","stop-opacity":".22"},gradient);
    node("stop",{offset:"100%","stop-color":"var(--history-line)","stop-opacity":"0"},gradient);
    const rankZones=makeRankZones(svg);paintRankZones(rankZones,min,max,l,width-r,t,b);
    for(let v=min;v<=max+step/1000;v+=step){const yy=y(v);node("line",{x1:l,x2:width-r,y1:yy,y2:yy,stroke:"var(--border)","stroke-dasharray":"3 5"});label(l-7,yy+4,Math.round(v),"end");}
    const annotationObstacles=[];
    if(ranks)annotationObstacles.push({x:width-r-37,y:t,w:37,h:b-t});

    if(ranks){
      const guides=new Map();
      for(const m of (compare?[10,11,13]:[mode]))for(const [v,name] of demoRanks[m])if(v>min&&v<max){
        const key=v+"|"+name; if(!guides.has(key))guides.set(key,{v,name,modes:[]});guides.get(key).modes.push(m);
      }
      let previous=-Infinity;
      for(const guide of [...guides.values()].sort((a,b)=>b.v-a.v)){
        const yy=y(guide.v),color=guide.modes.includes(mode)?"var(--history-line)":compareColors[guide.modes[0]];
        node("line",{"class":"history-rank-guide",x1:l,x2:width-r,y1:yy,y2:yy,stroke:color,"stroke-opacity":".48","stroke-dasharray":"7 5"});
        const ly=Math.max(t+9,yy-5,previous+12);previous=ly;
        if(ly<b-2){const txt=label(l+5,ly,guide.name+(compare?" · "+guide.modes.map(m=>names[m]).join("/"):"")+" · demo"); /* label is created directly */ svg.lastElementChild.setAttribute("fill",color);annotationObstacles.push({x:l+3,y:ly-11,w:Math.min(width-l-r,Math.max(75,(txt.textContent||"").length*6.2)),h:14});}
      }
    }
    if(range==="all"&&zoom===1){const k=Math.floor(points.length/3),xx=x(k);node("line",{x1:xx,x2:xx,y1:t,y2:b,stroke:"var(--muted)","stroke-dasharray":"4 5"});label(xx+4,t+12,"Season reset · demo");}
    coords=points.map((p,i)=>({x:x(i),y:y(p.v)}));
    const renderIndices=historyRenderIndices(coords,0,coords.length-1,Math.max(80,Math.floor((width-l-r)*2)),p=>p.y);replayVertices=renderIndices.map(i=>coords[i]);const path=renderIndices.map((idx,i)=>(i?"L":"M")+coords[idx].x+" "+coords[idx].y).join(" ");
    node("path",{"data-history-animated":"",d:path+" L"+x(points.length-1)+" "+b+" L"+l+" "+b+" Z",fill:"url(#historyArea)"});
    if(colors&&!compare&&!zoomAnim&&renderIndices.length===coords.length&&coords.length<=350){
      for(let i=1;i<coords.length;i++){
        const a=coords[i-1],c=coords[i],delta=vals[i]-vals[i-1];
        const main="var(--history-line)";
        const lineSeg=node("line",{"data-history-animated":"",x1:a.x,y1:a.y,x2:c.x,y2:c.y,stroke:main,"stroke-width":"3.5","stroke-linecap":"round","class":"history-mmr-segment"});
        segmentLines.push({index:i,line:lineSeg});
      }
    }else node("path",{"data-history-animated":"",d:path,fill:"none",stroke:"var(--history-line)","stroke-width":colors&&!compare?"3.5":"2.3","stroke-linejoin":"round","stroke-linecap":"round"});
        for(const s of others)node("path",{"data-history-animated":"",d:historyRenderIndices(s.points,0,s.points.length-1,Math.max(80,Math.floor((width-l-r)*2)),p=>p.v).map((idx,i)=>(i?"L":"M")+x(idx)+" "+y(s.points[idx].v)).join(" "),fill:"none",stroke:compareColors[s.m],"stroke-width":"1.7","stroke-dasharray":"5 3","stroke-linejoin":"round"});
    const peakIndex=vals.indexOf(Math.max(...vals)),peak=coords[peakIndex],lowIndex=vals.indexOf(Math.min(...vals)),lowCoord=coords[lowIndex];
    // Compact, distinct extrema: diamond for peak, inverted triangle for trough.
    // Labels float above/below the graph line and avoid overlapping each other.
    const markerSize=4.8;
    node("path",{d:`M ${peak.x} ${peak.y-markerSize} L ${peak.x+markerSize} ${peak.y} L ${peak.x} ${peak.y+markerSize} L ${peak.x-markerSize} ${peak.y} Z`,fill:"var(--history-line)",stroke:"var(--bg)","stroke-width":"1.5","class":"history-extreme-glyph","data-history-animated":""});
    node("path",{d:`M ${lowCoord.x-markerSize} ${lowCoord.y-markerSize/2} L ${lowCoord.x+markerSize} ${lowCoord.y-markerSize/2} L ${lowCoord.x} ${lowCoord.y+markerSize} Z`,fill:"var(--panel)",stroke:"var(--history-line)","stroke-width":"1.8","class":"history-extreme-glyph","data-history-animated":""});
    function extremeTag(point,value,kind,above){
      const caption=kind+" · "+value,w=Math.max(61,caption.length*5.8+14),h=18;
      const box=annotationPosition(point.x,point.y,w,h,above,l,width-r,t,b,annotationObstacles);
      if(!box)return;
      const g=node("g",{"class":"history-extreme-tag","pointer-events":"none"});
      if(Math.abs(box.x+w/2-point.x)>12||Math.abs(box.y+h/2-point.y)>29)node("line",{x1:point.x,y1:point.y,x2:Math.max(box.x,Math.min(box.x+w,point.x)),y2:Math.max(box.y,Math.min(box.y+h,point.y)),stroke:"var(--history-line)","stroke-opacity":".4"},g);
      node("rect",{x:box.x,y:box.y,width:w,height:h,rx:6,fill:"var(--panel)",stroke:"var(--history-line)","stroke-opacity":".32","stroke-width":".8"},g);
      node("text",{x:box.x+w/2,y:box.y+12,"text-anchor":"middle",fill:"var(--history-line)","font-size":"10","font-weight":"650"},g).textContent=caption;
    }
    const demoIndex=demoPeakIndex-Math.round(viewStart*(fullPoints.length-points.length));
    if(demoIndex!==peakIndex)extremeTag(peak,vals[peakIndex],"HIGH",true);
    paintPeakGuide(makePeakGuide(svg),coords[demoIndex],l,width-r,t,b);
    extremeTag(lowCoord,vals[lowIndex],"LOW",false);
    const marks=Math.max(3,Math.min(7,Math.floor(width/95)));
    for(let i=0;i<marks;i++){const k=Math.round(i*(points.length-1)/(marks-1)),date=new Date(points[k].t);label(x(k),height-8,(range==="1"||(range==="custom"&&span<=2))?date.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"}):date.toLocaleDateString(undefined,{month:"short",day:"numeric",year:span>365?"2-digit":undefined}),i===0?"start":i===marks-1?"end":"middle");}
    marker=node("g",{visibility:"hidden","class":"history-marker"});line=node("line",{y1:t,y2:b,stroke:"var(--history-line)","stroke-opacity":".5","stroke-dasharray":"3 4"},marker);circle=node("circle",{r:"4.5",fill:"var(--history-line)",stroke:"var(--bg)","stroke-width":"2"},marker);
    for(const series of others)comparisonMarkers.push({series,y,replayVertices:historyRenderIndices(series.points,0,series.points.length-1,Math.max(80,Math.floor((width-l-r)*2)),p=>p.v).map(i=>({x:x(i),y:y(series.points[i].v)})),dot:node("circle",{r:"4.5",fill:compareColors[series.m],stroke:"var(--bg)","stroke-width":"2"},marker)});
    scrub.max=points.length-1;show(reset?points.length-1:active);
    const mini=document.getElementById("historyMiniSvg");const miniCacheKey=mode+"|"+range+"|"+width+"|"+fullPoints.length+"|"+(fullPoints[0]?.t||0);if(mini.dataset.cacheKey!==miniCacheKey){mini.replaceChildren();mini.dataset.cacheKey=miniCacheKey;mini.setAttribute("viewBox","0 0 "+width+" 55");const overviewVals=fullPoints.map(p=>p.v),minV=Math.min(...overviewVals),maxV=Math.max(...overviewVals),spread=Math.max(1,maxV-minV);miniScale=[minV,spread];const miniPath=overviewVals.map((v,i)=>(i?"L":"M")+(i/(overviewVals.length-1)*width).toFixed(1)+" "+(49-(v-minV)/spread*42).toFixed(1)).join(" ");const miniLine=document.createElementNS(ns,"path");miniLine.setAttribute("id","historyMiniLine");miniLine.setAttribute("d",miniPath);miniLine.setAttribute("fill","none");miniLine.setAttribute("stroke","var(--history-line)");miniLine.setAttribute("stroke-width","2");mini.appendChild(miniLine);const dots=document.createElementNS(ns,"g");dots.setAttribute("id","historyMiniDots");const showMiniDots=width/Math.max(1,overviewVals.length-1)>=14;dots.style.display=showMiniDots?"":"none";if(showMiniDots)overviewVals.forEach((v,i)=>{const dot=document.createElementNS(ns,"circle");dot.setAttribute("cx",(i/(overviewVals.length-1)*width).toFixed(1));dot.setAttribute("cy",(49-(v-minV)/spread*42).toFixed(1));dot.setAttribute("r",width<420?"2.3":"2.8");dot.setAttribute("fill","var(--history-line)");dot.setAttribute("opacity",".7");dot.setAttribute("data-mini-point",i);dots.appendChild(dot);});mini.appendChild(dots);const halo=document.createElementNS(ns,"circle");halo.setAttribute("id","historyMiniHalo");halo.setAttribute("r","6");halo.setAttribute("fill","var(--history-line)");halo.setAttribute("stroke","var(--bg)");halo.setAttribute("stroke-width","2");halo.setAttribute("pointer-events","none");mini.appendChild(halo);}const miniLine=mini.querySelector("#historyMiniLine");updateMiniCursor(Math.round(viewStart*(fullPoints.length-points.length))+active);
    let progressEl=document.getElementById("historyMiniProgress");if(!progressEl){progressEl=document.createElement("div");progressEl.id="historyMiniProgress";document.getElementById("historyMinimap").appendChild(progressEl);}progressEl.style.width=replaying?"0%":"100%";miniLine.style.clipPath="inset(0 0 0 0)";
    const windowEl=document.getElementById("historyMiniWindow");windowEl.style.left=(viewStart*(100-100/zoom))+"%";windowEl.style.width=(100/zoom)+"%";windowEl.classList.toggle("history-mini-zoomed",zoom>1);windowEl.style.pointerEvents=zoom>1?"auto":"none";
    refreshSelection();const milestones=document.getElementById("historyMilestones");milestones.replaceChildren();const thresholds=demoRanks[mode];for(const [threshold,name] of thresholds){const i=vals.findIndex((v,k)=>k>0&&v>=threshold&&vals[k-1]<threshold);if(i>=0){const badge=document.createElement("span");badge.textContent="🏆 "+name+" · "+new Date(points[i].t).toLocaleDateString()+" · demo";milestones.appendChild(badge);}}

  }

  const minimap=document.getElementById("historyMinimap");document.getElementById("historyLatest").addEventListener("click",()=>{if(!fullPoints.length)return;setZoom(zoom,undefined,zoom<=1?0:1);});let pendingMiniTarget=null,miniDragging=false,dragOffset=0,miniResize=null,dragVelocity=0,lastDragFraction=0,lastDragTime=0,momentumFrame=0;
  const zoomIn=document.getElementById("historyZoomIn"),zoomOut=document.getElementById("historyZoomOut"),zoomReset=document.getElementById("historyZoomReset");
  function updateNavigator(){document.getElementById("historyZoomLevel").textContent=zoom.toFixed(zoom%1?1:0)+"×";zoomOut.disabled=zoom<=1;zoomIn.disabled=zoom>=64;zoomReset.disabled=zoom<=1;if(points.length){const fmt=p=>new Date(p.t).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});document.getElementById("historyNavDates").textContent=fmt(points[0])+" – "+fmt(points.at(-1))+" · "+points.length+" matches";const ruler=document.getElementById("historyMiniRuler");if(ruler&&fullPoints.length){ruler.firstElementChild.textContent=fmt(fullPoints[0]);ruler.children[1].textContent=fmt(fullPoints[Math.floor(fullPoints.length/2)]);ruler.lastElementChild.textContent=fmt(fullPoints.at(-1));}}}
  zoomIn.addEventListener("click",()=>setZoom((zoomAnim?.targetZoom??zoom)*2));zoomOut.addEventListener("click",()=>setZoom((zoomAnim?.targetZoom??zoom)/2));zoomReset.addEventListener("click",()=>setZoom(1));
  function seekMini(e){if(!fullPoints.length)return;const rect=minimap.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));if(replaying||pausedAt)stopReplay();if(zoom>1){if(miniResize){const left=viewStart*(1-1/zoom),right=left+1/zoom,minWidth=1/64;const newLeft=miniResize==="left"?Math.min(right-minWidth,Math.max(0,fraction)):left,newRight=miniResize==="right"?Math.max(left+minWidth,Math.min(1,fraction)):right;const nextZoom=Math.min(64,1/(newRight-newLeft));pendingMiniTarget=[nextZoom,nextZoom<=1?0:newLeft/(1-1/nextZoom)];cancelAnimationFrame(dragFrame);dragFrame=requestAnimationFrame(()=>{const target=pendingMiniTarget;pendingMiniTarget=null;if(target)setZoom(target[0],undefined,target[1]);});}else{const next=Math.max(0,Math.min(1,(fraction-dragOffset)/(1-1/zoom)));const now=performance.now(),dt=now-lastDragTime;if(dt>0&&dt<120)dragVelocity=(next-lastDragFraction)/dt;lastDragFraction=next;lastDragTime=now;pendingMiniTarget=[zoom,next];cancelAnimationFrame(dragFrame);dragFrame=requestAnimationFrame(()=>{const target=pendingMiniTarget;pendingMiniTarget=null;if(target)setZoom(target[0],undefined,target[1]);});}}else{show(Math.round(fraction*(points.length-1)),true);displayMMR(points[active].v);}}
  minimap.addEventListener("pointerdown",e=>{minimap.classList.add("is-dragging");cancelAnimationFrame(zoomFrame);cancelAnimationFrame(momentumFrame);dragVelocity=0;const rect=minimap.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)),left=viewStart*(1-1/zoom);const edgeTolerance=Math.min(.025,10/rect.width);miniResize=zoom>1&&Math.abs(fraction-left)<edgeTolerance?"left":zoom>1&&Math.abs(fraction-left-1/zoom)<edgeTolerance?"right":null;dragOffset=zoom>1&&fraction>=left&&fraction<=left+1/zoom?fraction-left:1/(2*zoom);lastDragFraction=viewStart;lastDragTime=performance.now();miniDragging=true;minimap.setPointerCapture(e.pointerId);seekMini(e);});
  minimap.addEventListener("pointermove",e=>{if(miniDragging)seekMini(e);});
  for(const ev of ["pointerup","pointercancel","lostpointercapture"])minimap.addEventListener(ev,()=>{if(!miniDragging)return;cancelAnimationFrame(dragFrame);if(pendingMiniTarget){const target=pendingMiniTarget;pendingMiniTarget=null;setZoom(target[0],undefined,target[1]);}miniDragging=false;minimap.classList.remove("is-dragging");miniResize=null;if(zoomAnim){const dest=zoomAnim;setZoom(dest.targetZoom,undefined,dest.targetStart);}});
  minimap.addEventListener("dblclick",()=>setZoom(zoom*2));
  minimap.addEventListener("wheel",e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();const rect=minimap.getBoundingClientRect();setZoom(zoom*(e.deltaY<0?2:.5),Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)));},{passive:false});
  root.querySelectorAll("[data-history-mode],[data-history-range]").forEach(btn=>btn.addEventListener("click",()=>{
    const key=btn.hasAttribute("data-history-mode")?"mode":"range";const before=rangeSnapshot();clearSelection();
    if(key==="mode")mode=Number(btn.dataset.historyMode);else {range=btn.dataset.historyRange;customButton.setAttribute("aria-pressed","false");}
    root.querySelectorAll("[data-history-"+key+"]").forEach(b=>b.setAttribute("aria-pressed",String(b===btn)));
    zoom=1;viewStart=0;document.getElementById("historyResetZoom").hidden=true;draw(true);updateNavigator();animateRangeChange(before);
  }));
  for(const [id,change] of [["historyColors",()=>colors=!colors],["historyRanks",()=>ranks=!ranks],["historyCompare",()=>compare=!compare]]){const btn=document.getElementById(id);btn.addEventListener("click",()=>{btn.setAttribute("aria-pressed",String(change()));draw();});}
  const peakScale=document.getElementById("historyPeakScale");
  peakScale.addEventListener("click",()=>{peakFull=!peakFull;peakScale.setAttribute("aria-pressed",String(peakFull));peakScale.textContent=peakFull?"Peak: Full scale":"Peak: Smart";const before=rangeSnapshot();draw();animateRangeChange(before);});
  const resetZoom=document.getElementById("historyResetZoom");
  let zoomFrame=0,dragFrame=0,zoomTransition=null,zoomAnim=null;
  // Keep the live chart DOM intact during zoom; animate a clipped, persistent preview.
  draw=rlPerf.wrap("History full draw",draw);
  function renderViewport(){draw();updateNavigator();}
  function zoomBounds(z,start){
    const n=Math.min(fullPoints.length,Math.max(3,Math.ceil(fullPoints.length/z)));
    const first=start*(fullPoints.length-n);
    return [first,first+n-1];
  }
  function setZoom(z,focus,panTarget,gesture=false){rlPerf.begin(gesture?"History gesture":"History zoom / pan",gesture?100:480);if(rangeAnimation){cancelRangeAnimation();renderViewport();}
    if(fullPoints.length<3||width<100||height<100)return;
    const targetZoom=Math.max(1,Math.min(64,z));
    const center=focus===undefined?viewStart*(1-1/zoom)+1/(2*zoom):focus;
    const targetStart=targetZoom===1?0:Math.max(0,Math.min(1,panTarget===undefined?(center-1/(2*targetZoom))/(1-1/targetZoom):panTarget));
    if(Math.abs(targetZoom-zoom)<.001&&Math.abs(targetStart-viewStart)<.00001&&!zoomAnim)return;
    if(replaying||pausedAt)stopReplay();
    cancelAnimationFrame(zoomFrame);cancelAnimationFrame(dragFrame);cancelAnimationFrame(momentumFrame);
    const previous=zoomAnim;
    const from=previous&&previous.layer.isConnected?previous.bounds:zoomBounds(zoom,viewStart);
    const oldScale=previous&&previous.layer.isConnected?previous.scale:null;
    if(previous&&!previous.layer.isConnected)zoomAnim=null;
    if(motionReduced.matches){zoom=targetZoom;viewStart=targetStart;resetZoom.hidden=zoom===1;renderViewport();return;}
    const directDrag=(miniDragging&&panTarget!==undefined)||gesture;
    const to=zoomBounds(targetZoom,targetStart),fromZoom=zoom,fromStart=viewStart;if(!directDrag){to[0]=Math.round(to[0]);to[1]=Math.round(to[1]);}
    const l=44,r=13,t=13,b=height-29,w=width-l-r;
    const span=range==="custom"&&customWindow?Math.max(1/1440,(customWindow.end-customWindow.start)/day):range==="all"?60:Number(range);
    const series=[{m:mode,data:fullPoints}];
    if(compare)for(const m of [10,11,13])if(m!==mode)series.push({m,data:seriesFor(m,span,fullPoints.length,fullPoints.at(-1).t)});
    function scaleFor(bounds){
      let lo=Infinity,hi=-Infinity;
      for(const row of series)for(let i=Math.floor(bounds[0]);i<=Math.ceil(bounds[1]);i++){const v=row.data[i]?.v;if(Number.isFinite(v)){lo=Math.min(lo,v);hi=Math.max(hi,v);}}
      lo=peakFull?0:lo-15;hi=Math.max(hi,peakFull?demoPeakValue():-Infinity)+15;
      const raw=(hi-lo)/4,mag=10**Math.floor(Math.log10(raw)),step=([1,2,2.5,5,10].find(n=>n*mag>=raw)||10)*mag;
      return [Math.floor(lo/step)*step,Math.ceil(hi/step)*step];
    }
    const fromScale=oldScale||scaleFor(from),naturalScale=scaleFor(to);
    let toScale=naturalScale;
    if(directDrag&&!gesture){
      // A horizontal gesture must not repeatedly resize the vertical camera.
      // Use the same scale until visible values approach its edges.
      let actualLow=Infinity,actualHigh=-Infinity;
      for(const row of series)for(let i=Math.max(0,Math.floor(to[0]));i<=Math.min(row.data.length-1,Math.ceil(to[1]));i++){
        actualLow=Math.min(actualLow,row.data[i].v);actualHigh=Math.max(actualHigh,row.data[i].v);
      }
      if(peakFull){actualLow=0;actualHigh=Math.max(actualHigh,demoPeakValue());}
      const spanY=Math.max(fromScale[1]-fromScale[0],actualHigh-actualLow+30,100);
      const lowLimit=actualHigh+15-spanY,highLimit=actualLow-15;
      const bottom=Math.max(lowLimit,Math.min(highLimit,fromScale[0]));
      toScale=[bottom,bottom+spanY];
    }
    const reusable=previous&&previous.layer.isConnected&&previous.key===`${mode}|${range}|${width}|${height}|${compare}|${colors}`;if(previous&&!reusable&&previous.layer.isConnected){previous.layer.remove();previous.originals.forEach(([el,v])=>v===null?el.removeAttribute("visibility"):el.setAttribute("visibility",v));}const layer=reusable?previous.layer:node("g",{"pointer-events":"none","aria-hidden":"true"});
    let gridRows,fill,strokes,dates,originalVisibility,zoomZones,zoomExtrema,zoomPeak;if(reusable){({gridRows,fill,strokes,dates,originals:originalVisibility,zoomZones,zoomExtrema,zoomPeak}=previous);}else{const defs=node("defs",{},layer),clip=node("clipPath",{id:"historyZoomViewportClip"},defs);
    node("rect",{x:l,y:t,width:w,height:b-t},clip);
    zoomZones=makeRankZones(layer);
    const grid=node("g",{},layer);gridRows=Array.from({length:5},()=>({line:node("line",{x1:l,x2:width-r,stroke:"var(--border)","stroke-dasharray":"3 5"},grid),text:node("text",{x:l-7,fill:"var(--muted)","font-size":"11","text-anchor":"end"},grid)}));
    const graph=node("g",{"clip-path":"url(#historyZoomViewportClip)"},layer);
    fill=node("path",{fill:"url(#historyArea)"},graph);
    strokes=series.map(row=>node("path",{fill:"none",stroke:row.m===mode?"var(--history-line)":compareColors[row.m],"stroke-width":row.m===mode?(colors&&!compare?"3.5":"2.3"):"1.7","stroke-linejoin":"round","stroke-linecap":"round",...(row.m===mode?{}:{"stroke-dasharray":"5 3"})},graph));
    zoomExtrema=makeMovingExtrema(layer);zoomPeak=makePeakGuide(layer);
    dates=Array.from({length:Math.max(3,Math.min(7,Math.floor(width/95)))},(_,i)=>node("text",{x:l+w*i/(Math.max(3,Math.min(7,Math.floor(width/95)))-1),y:height-8,fill:"var(--muted)","font-size":"11","text-anchor":i===0?"start":i===Math.max(3,Math.min(7,Math.floor(width/95)))-1?"end":"middle"},layer));
    const originals=[...svg.children].filter(el=>el!==layer&&el.tagName.toLowerCase()!=="defs");
    originalVisibility=originals.map(el=>[el,el.getAttribute("visibility")]);originals.forEach(el=>el.setAttribute("visibility","hidden"));}
    const miniWindow=document.getElementById("historyMiniWindow");
    const formatDate=new Intl.DateTimeFormat(undefined,range==="1"||(range==="custom"&&span<=2)?{hour:"numeric",minute:"2-digit"}:{month:"short",day:"numeric",year:span>365?"2-digit":undefined});
    const mix=(a,b,p)=>a+(b-a)*p;
    function paint(p){
      const paintStart=performance.now();
      const left=mix(from[0],to[0],p),right=mix(from[1],to[1],p),lo=mix(fromScale[0],toScale[0],p),hi=mix(fromScale[1],toScale[1],p);
      zoomAnim.bounds=[left,right];zoomAnim.scale=[lo,hi];
      const x=i=>l+w*(i-left)/Math.max(.001,right-left),y=v=>b-(v-lo)/(hi-lo)*(b-t);
      for(let k=0;k<series.length;k++){
        const data=series[k].data,first=Math.max(0,Math.floor(left)),last=Math.min(data.length-1,Math.ceil(right));
        let d="";
        const indices=historyRenderIndices(data,first,last,historyRenderBudget(w),p=>p.v);for(const i of indices)d+=(i===first?"M":"L")+x(i).toFixed(2)+" "+y(data[i].v).toFixed(2)+" ";
        strokes[k].setAttribute("d",d);
        if(k===0)fill.setAttribute("d",d+"L"+x(last)+" "+b+" L"+x(first)+" "+b+" Z");
      }
      paintRankZones(zoomZones,lo,hi,l,width-r,t,b);paintPeakGuide(zoomPeak,demoPeakIndex>=left&&demoPeakIndex<=right?{x:x(demoPeakIndex),y:y(demoPeakValue())}:null,l,width-r,t,b);
      const values=series[0].data,first=Math.max(0,Math.ceil(left)),last=Math.min(values.length-1,Math.floor(right));
      if(last>=first){let top=first,bottom=first;for(let i=first+1;i<=last;i++){if(values[i].v>values[top].v)top=i;if(values[i].v<values[bottom].v)bottom=i;}paintMovingExtrema(zoomExtrema,[top,bottom].map(i=>({x:x(i),y:y(values[i].v),v:values[i].v})),l,width-r,t,b,p===1&&!directDrag?1:directDrag?.40:.60);}
      gridRows.forEach((row,i)=>{const yy=t+(b-t)*i/4;row.line.setAttribute("y1",yy);row.line.setAttribute("y2",yy);row.text.setAttribute("y",yy+4);row.text.textContent=Math.round(mix(hi,lo,i/4));});
      dates.forEach((el,i)=>{const idx=Math.round(mix(left,right,i/(dates.length-1)));el.textContent=formatDate.format(new Date(fullPoints[idx].t));});
      if(miniWindow){miniWindow.style.left=(viewStart*(100-100/zoom))+"%";miniWindow.style.width=(100/zoom)+"%";}
      const cost=performance.now()-paintStart;rlPerf.cost("History zoom / pan",cost);historyLastPaint=cost;if(cost>7){historySlowFrames++;historyFastFrames=0;}else if(cost<3){historyFastFrames++;historySlowFrames=0;}else{historySlowFrames=0;historyFastFrames=0;}if(historySlowFrames>=4){historyQuality=Math.max(.35,historyQuality*.8);historySlowFrames=0;}if(historyFastFrames>=45){historyQuality=Math.min(1,historyQuality+.1);historyFastFrames=0;}
    }
    const started=performance.now();
    zoomAnim={layer,bounds:from,scale:fromScale,originals:originalVisibility,gridRows,fill,strokes,dates,zoomZones,zoomExtrema,zoomPeak,key:`${mode}|${range}|${width}|${height}|${compare}|${colors}`,targetZoom,targetStart};
    if(directDrag){zoom=targetZoom;viewStart=targetStart;paint(1);resetZoom.hidden=zoom===1;return;}
    paint(0);
    function tick(now){
      if(!zoomAnim||zoomAnim.layer!==layer)return;
      if(!layer.isConnected){zoomAnim=null;return;}
      const p=Math.min(1,Math.max(0,(now-started)/(panTarget===undefined?440:miniDragging?110:300))),e=panTarget!==undefined&&miniDragging?1-Math.pow(1-p,2):p*p*(3-2*p);
      zoom=fromZoom*Math.pow(targetZoom/fromZoom,e);viewStart=mix(fromStart,targetStart,e);
      if(p<1){paint(e);zoomFrame=requestAnimationFrame(tick);}
      else{zoom=targetZoom;viewStart=targetStart;paint(1);zoomAnim=null;resetZoom.hidden=zoom===1;renderViewport();}
    }
    zoomFrame=requestAnimationFrame(tick);
  }
  resetZoom.addEventListener("click",()=>setZoom(1));
  svg.addEventListener("wheel",e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();setZoom(zoom*(e.deltaY<0?1.25:.8));},{passive:false});
  let pinch=0,pinchZoom=1,pinchCenter=.5,pinchFrame=0,pendingPinch=null;
  svg.addEventListener("touchstart",e=>{
    if(e.touches.length!==2)return;
    pinch=Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);
    pinchZoom=zoom;pinchCenter=viewStart*(1-1/zoom)+1/(2*zoom);
    tip.hidden=true;
  },{passive:true});
  function applyPinch(){pinchFrame=0;if(pendingPinch!==null){const z=pendingPinch;pendingPinch=null;setZoom(z,pinchCenter,undefined,true);}}
  svg.addEventListener("touchmove",e=>{
    if(e.touches.length!==2||!pinch)return;
    if(e.cancelable)e.preventDefault();
    const dist=Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);
    pendingPinch=Math.max(1,Math.min(64,pinchZoom*dist/pinch));
    if(!pinchFrame)pinchFrame=requestAnimationFrame(applyPinch);
  },{passive:false});
  function finishPinch(e){
    if(!pinch||e.touches.length>=2)return;
    cancelAnimationFrame(pinchFrame);applyPinch();pinch=0;
    if(zoomAnim){const dest=zoomAnim;setZoom(dest.targetZoom,undefined,dest.targetStart);}
  }
  svg.addEventListener("touchend",finishPinch);
  svg.addEventListener("touchcancel",finishPinch);
  svg.setAttribute("tabindex","0");svg.setAttribute("role","application");svg.setAttribute("aria-label","MMR history chart. Arrow keys select matches, plus and minus zoom.");
  svg.addEventListener("keydown",e=>{if(["ArrowLeft","ArrowRight","+","=","-","_"].includes(e.key)){e.preventDefault();if(e.key==="ArrowLeft"||e.key==="ArrowRight"){show(Math.max(0,Math.min(points.length-1,active+(e.key==="ArrowRight"?1:-1))),true);displayMMR(points[active].v);}else setZoom(zoom*(e.key==="+"||e.key==="="?2:.5));}});
  svg.addEventListener("dblclick",()=>setZoom(zoom*2));
  function nearestHistoryIndex(x){const first=coords[0].x,last=coords.at(-1).x;return Math.max(0,Math.min(coords.length-1,Math.round((x-first)/Math.max(1,last-first)*(coords.length-1))));}
  svg.addEventListener("pointermove",e=>{if(!coords.length||zoomAnim||rangeAnimation||selectionEnabled)return;const x=e.clientX-svg.getBoundingClientRect().left;const best=nearestHistoryIndex(x);show(best,true);displayMMR(points[best].v);});
  svg.addEventListener("pointerdown",e=>{if(!coords.length||zoomAnim||rangeAnimation||selectionEnabled)return;const x=e.clientX-svg.getBoundingClientRect().left;const best=nearestHistoryIndex(x);show(best,true);});
  svg.addEventListener("pointerleave",e=>{if(e.pointerType!=="touch")tip.hidden=true;});
  svg.addEventListener("touchstart",e=>{if(e.touches.length!==1||!coords.length||zoomAnim||rangeAnimation||selectionEnabled)return;const x=e.touches[0].clientX-svg.getBoundingClientRect().left;const best=nearestHistoryIndex(x);show(best,true);},{passive:true});
  svg.addEventListener("touchmove",e=>{if(e.touches.length!==1||!coords.length||zoomAnim||rangeAnimation||selectionEnabled)return;const x=e.touches[0].clientX-svg.getBoundingClientRect().left;const best=nearestHistoryIndex(x);show(best,true);},{passive:true});
  scrub.addEventListener("input",()=>{show(Number(scrub.value),true);displayMMR(points[active].v);});
  scrub.addEventListener("blur",()=>{tip.hidden=true;});
  if("ResizeObserver" in window)new ResizeObserver(()=>{if(Math.floor(plot.clientWidth)!==width||Math.floor(svg.clientHeight)!==height)draw();}).observe(plot);else window.addEventListener("resize",()=>draw());
  draw(true);updateNavigator();
}


