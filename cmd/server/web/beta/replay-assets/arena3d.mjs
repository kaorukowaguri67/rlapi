export async function createArena(stage,redraw){
 const T=await import("https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js");
 const scene=new T.Scene();scene.background=new T.Color(0x101b30);const renderer=new T.WebGLRenderer({antialias:true,powerPreference:"low-power"});renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));stage.prepend(renderer.domElement);
 const cam=new T.PerspectiveCamera(48,1,.1,150);scene.add(new T.HemisphereLight(0xdce9ff,0x233040,2));const light=new T.DirectionalLight(0xffffff,2);light.position.set(5,15,8);scene.add(light);
 const mat=c=>new T.MeshStandardMaterial({color:c,roughness:.75});function box(w,h,d,c,x,y,z,parent=scene){const m=new T.Mesh(new T.BoxGeometry(w,h,d),mat(c));m.position.set(x,y,z);parent.add(m);return m;}
 box(20.48,.12,25.6,0x235542,0,-.06,0);
 const lm=new T.LineBasicMaterial({color:0x9dc6b3});function line(p){scene.add(new T.Line(new T.BufferGeometry().setFromPoints(p.map(([x,z])=>new T.Vector3(x,.025,z))),lm));}
 line([[-10.24,-12.8],[10.24,-12.8],[10.24,12.8],[-10.24,12.8],[-10.24,-12.8]]);line([[-10.24,0],[10.24,0]]);line(Array.from({length:65},(_,i)=>[2.25*Math.cos(i*Math.PI/32),2.25*Math.sin(i*Math.PI/32)]));
 for(const side of [-1,1]){const c=side>0?0x398af8:0xe58c39;for(const x of [-2.23,2.23])box(.12,1.6,1.4,c,x,.8,side*13.5);box(4.58,.12,1.4,c,0,1.6,side*13.5);}
 const cars=[];for(let i=0;i<16;i++){const group=new T.Group();const body=box(.32,.12,.19,0xffffff,0,0,0,group);box(.13,.09,.16,0x26364a,-.025,.1,0,group);group.visible=false;scene.add(group);cars.push({group,body});}
 const ball=new T.Mesh(new T.SphereGeometry(.23,20,12),mat(0xece5d0));scene.add(ball);
 const target=new T.Vector3(),basis=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),-Math.PI/2),inverse=basis.clone().invert(),q=new T.Quaternion();
 // UE coordinates: x lateral, y longitudinal, z up; rotate +? mapping (x,z,-y) is -90 degrees about X.
 const set=(v,p)=>v.set(p[0]/400,p[2]/400,-p[1]/400);
 let az=.75,elev=.72,dist=36,drag=null,activeMode="orbit",visible=true;
 renderer.domElement.onpointerdown=e=>{if(activeMode!=="orbit")return;drag=[e.clientX,e.clientY];renderer.domElement.setPointerCapture(e.pointerId);};
 renderer.domElement.onpointermove=e=>{if(!drag)return;az-=(e.clientX-drag[0])*.008;elev=Math.max(.15,Math.min(1.48,elev+(e.clientY-drag[1])*.006));drag=[e.clientX,e.clientY];redraw();};
 renderer.domElement.onpointerup=renderer.domElement.onpointercancel=()=>drag=null;renderer.domElement.addEventListener("wheel",e=>{if(activeMode!=="orbit")return;e.preventDefault();dist=Math.max(8,Math.min(65,dist+e.deltaY*.025));redraw()},{passive:false});
 return {show(v){visible=v;renderer.domElement.hidden=!v},draw(s,mode,slot){if(!visible)return;activeMode=mode;cars.forEach(({group,body},i)=>{const p=s.players[i];group.visible=!!p;if(!p)return;set(group.position,p.position);body.material.color.setHex(p.team===0?0x368df5:p.team===1?0xf09039:0x9aa7b3);if(p.rotation){q.set(...p.rotation);group.quaternion.copy(basis).multiply(q).multiply(inverse);}else group.quaternion.identity();});ball.visible=!!s.ball;if(s.ball)set(ball.position,s.ball);target.set(0,0,0);const car=cars[slot]?.group;if(mode==="chase"&&car?.visible){target.copy(car.position);cam.position.copy(target).add(new T.Vector3(-5,2.5,0).applyQuaternion(car.quaternion));}else if(mode==="ball"&&ball.visible){target.copy(ball.position);cam.position.copy(target).add(new T.Vector3(8,7,10));}else if(mode==="top"){cam.position.set(0,36,.01);}else cam.position.set(dist*Math.cos(elev)*Math.sin(az),dist*Math.sin(elev),dist*Math.cos(elev)*Math.cos(az));cam.lookAt(target);const w=stage.clientWidth,h=stage.clientHeight;if(renderer.domElement.clientWidth!==w||renderer.domElement.clientHeight!==h||cam.aspect!==w/h){renderer.setSize(w,h);cam.aspect=w/h;cam.updateProjectionMatrix();}renderer.render(scene,cam);},dispose(){scene.traverse(o=>{o.geometry?.dispose();o.material?.dispose()});renderer.dispose();renderer.domElement.remove();}};
}
