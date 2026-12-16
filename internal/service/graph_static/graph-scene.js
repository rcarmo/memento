import * as THREE from "./vendor/three.module.min.js";
import { diagnosticSummary } from "./diagnostics.js";

const colours = {
  project: 0x2b6cb0, instance: 0x2a7a3a, person: 0xc87020, service: 0xc05050,
  system: 0x7250a0, skill: 0x408090, cluster: 0x90a8c0, default: 0x607890,
};

export class GraphScene {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas; this.callbacks = callbacks; this.nodes = []; this.edges = [];
    this.scene = new THREE.Scene(); this.scene.fog = new THREE.FogExp2(0x071018, 0.028);
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.15, 180); this.camera.position.set(0, 2, 16);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); this.renderer.setClearColor(0x071018,1); this.renderer.outputColorSpace=THREE.SRGBColorSpace; this.renderer.toneMapping=THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure=1.15;
    this.raycaster = new THREE.Raycaster(); this.pointer = new THREE.Vector2();
    this.matrix = new THREE.Matrix4(); this.projected = new THREE.Vector3();
    this.autoFit = false; this.label=document.createElement("div");this.label.className="node-label";this.label.hidden=true;this.canvas.parentElement.appendChild(this.label);
    this.layoutSettled = true;
    this.nodeGroup = new THREE.Group(); this.edgeGroup = new THREE.Group(); this.selectedEdgeGroup=new THREE.Group(); this.haloGroup=new THREE.Group(); this.scene.add(this.edgeGroup,this.selectedEdgeGroup,this.haloGroup,this.nodeGroup);
    this.scene.add(new THREE.HemisphereLight(0xddeeff, 0x302018, 1.7));
    const light = new THREE.DirectionalLight(0xffffff, 1.1); light.position.set(5, 8, 10); this.scene.add(light);
    this.target = new THREE.Vector3(); this.yaw = 0; this.pitch = 0.12; this.distance = 16; this.focusTween=null;this.lastTelemetry=0;this.visibleEdgeCount=0;
    this.drag = null; this.pointers = new Map(); this.lastFrame = performance.now(); this.frames = [];
    this.worker = new Worker(new URL("./layout-worker.js", import.meta.url), { type: "module" });
    this.layoutId=0; this.clusterLabels=[];
    this.worker.onmessage = ({ data }) => {
      if (data.type !== "positions" || data.layoutId !== this.layoutId || this.disposed) return;
      // A slow frame needs the newest complete snapshot, not every intermediate one.
      this.pendingPositions = data;
      this.invalidate();
    };
    this.bind();
    this.observer = new ResizeObserver(() => this.resize());
    for (const el of canvas.closest(".app")?.querySelectorAll(".viewport,.controls,.inspector,.legend") || []) this.observer.observe(el);
    this.resize();
  }
  bind() {
    const c = this.canvas;
    this.listeners = new AbortController();
    const listen = (target, name, handler, options = {}) => target.addEventListener(name, handler, { ...options, signal: this.listeners.signal });
    listen(c,"pointerdown", (e) => { this.cancelFocus();this.hideHover();c.setPointerCapture(e.pointerId); this.pointers.set(e.pointerId, e); this.drag = { x:e.clientX,y:e.clientY,moved:this.pointers.size>1 }; });
    listen(c, "pointermove", (e) => {
      if (!this.pointers.has(e.pointerId)){this.pendingHover = e;
        if (!this.hoverFrame) this.hoverFrame = requestAnimationFrame(() => {
          this.hoverFrame = null;
          if (this.pendingHover) this.hover(this.pendingHover);
        });
        return;} this.invalidate(); const old=this.pointers.get(e.pointerId); this.pointers.set(e.pointerId,e);
      if (this.pointers.size===1 && old) {
        if (this.drag) this.drag.moved ||= Math.hypot(e.clientX-this.drag.x, e.clientY-this.drag.y) > 4;
        if (this.drag?.moved) {
          const dx=e.clientX-old.clientX, dy=e.clientY-old.clientY;
          if (e.shiftKey) {
            const units = 2*this.distance*Math.tan(THREE.MathUtils.degToRad(this.camera.fov/2))/c.clientHeight;
            this.target.addScaledVector(this.projected.setFromMatrixColumn(this.camera.matrixWorld,0), -dx*units);
            this.target.addScaledVector(this.projected.setFromMatrixColumn(this.camera.matrixWorld,1), dy*units);
          } else {
            this.yaw -= dx*.006;
            this.pitch = THREE.MathUtils.clamp(this.pitch-dy*.006, -1.35, 1.35);
          }
        } }
      if (this.pointers.size===2) { if(this.drag)this.drag.moved=true; const ps=[...this.pointers.values()]; const d=Math.hypot(ps[0].clientX-ps[1].clientX,ps[0].clientY-ps[1].clientY); if(d>0){if(this.pinch)this.zoom(this.pinch.distance*this.pinch.d/d); else this.pinch={d,distance:this.distance};} }
    });
    listen(c, "pointerup", (e) => { const click=this.pointers.size===1&&this.drag&&!this.drag.moved; this.pointers.delete(e.pointerId); this.pinch=null; if(click)this.pick(e); this.drag=null; this.invalidate(); });
    listen(c, "pointercancel", (e) => { this.pointers.delete(e.pointerId); this.drag=null; this.pinch=null; this.invalidate(); });
    listen(c, "lostpointercapture", (e) => { this.pointers.delete(e.pointerId); this.drag=null; this.pinch=null; this.invalidate(); });
    listen(c, "wheel", (e) => { this.cancelFocus();this.invalidate();e.preventDefault(); this.zoom(this.distance*Math.exp(e.deltaY*.001)); }, { passive:false });
    listen(c, "pointerleave", () => this.hideHover());
    listen(c, "keydown", event => {
      if (event.key === "Escape") this.callbacks.back?.();
      if (event.key.toLowerCase() === "f" && !event.ctrlKey && !event.metaKey) this.fit();
    });
    listen(window, "resize", () => this.resize());
    listen(c, "webglcontextlost", event => {
      event.preventDefault();
      this.contextLost = true;
      this.pause();
      this.callbacks.contextLost?.(true);
    });
    // Three registers its restoration handler in the renderer constructor.
    // Redraw even if the layout had already settled when the context went away.
    listen(c, "webglcontextrestored", () => {
      this.contextLost = false;
      this.callbacks.contextLost?.(false);
      this.resume();
    });
    listen(window, "pagehide", event => {
      if (!event.persisted) return this.dispose();
      this.inCache = true;
      this.pause();
    });
    listen(window, "pageshow", event => {
      if (!event.persisted) return;
      this.inCache = false;
      this.resume();
    });
    listen(document, "visibilitychange", () => document.hidden ? this.pause() : this.resume());
  }
  pause() {
    cancelAnimationFrame(this.animationFrame);
    this.animationFrame = null;
    this.drag = this.pinch = null;
    this.pointers.clear();
    this.hideHover();
    if (!this.layoutSettled && !this.paused) {
      this.layoutId++;
      this.pendingPositions = null;
      this.worker.postMessage({ type: "stop" });
    }
    this.paused = true;
  }
  resume() {
    if (this.disposed || document.hidden || this.contextLost || this.inCache) return;
    const restart = this.paused && !this.layoutSettled;
    this.paused = false;
    this.resize();
    if (restart) this.restartLayout();
  }
  invalidate() {
    if (this.disposed || this.paused || this.animationFrame != null || document.hidden) return;
    this.animationFrame = requestAnimationFrame(() => this.animate());
  }
  setGraph(nodes, edges, settings={}) {
    if (this.disposed) return;
    this.clear();
    this.cancelFocus();
    this.matches = this.diagnosticMarkers = null;
    this.nodes = nodes;
    this.lastCount = null;
    this.edges = edges;
    this.settings = settings;
    this.byId = new Map(nodes.map(node => [node.id, node]));
    this.renderer.setPixelRatio(nodes.length>1000 ? 1 : Math.min(devicePixelRatio,1.6));
    this.resize();
    this.createNodes();
    this.buildEdges();
    this.drawSelectedEdges();
    this.createClusterLabels();
    this.restartLayout();
    if (settings.fit) this.fit();
    if (!nodes.length) this.cancelFocus();
  }
  createNodes() {
    this.sizeDomain = this.metricDomain(this.nodes);
    this.radii = this.nodes.map(n => this.radius(n));
    this.largePoints = null;
    this.meshes = [];
    const colour = new THREE.Color();
    if (this.nodes.length > 1000) {
      const count = this.nodes.length;
      const geometry = new THREE.BufferGeometry();
      const sizes = new Float32Array(count), coloursRGB = new Float32Array(count*3);
      this.nodes.forEach((node,i) => {
        colour.setHex(colours[node.type] || colours.default).toArray(coloursRGB,i*3);
        sizes[i] = THREE.MathUtils.clamp(this.radii[i]*14,3,11);
      });
      geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count*3),3).setUsage(THREE.DynamicDrawUsage));
      geometry.setAttribute("color", new THREE.BufferAttribute(coloursRGB,3));
      geometry.setAttribute("size", new THREE.BufferAttribute(sizes,1));
      const material = new THREE.ShaderMaterial({transparent:true,depthWrite:false,vertexColors:true,
        vertexShader:`attribute float size; varying vec3 vColor;
          void main(){vColor=color;vec4 mv=modelViewMatrix*vec4(position,1.0);
            gl_PointSize=clamp(size*(14.0/-mv.z),2.5,12.0);gl_Position=projectionMatrix*mv;}`,
        fragmentShader:`varying vec3 vColor;
          void main(){float d=length(gl_PointCoord-.5);if(d>.5)discard;
            float glow=1.0-smoothstep(.08,.5,d);gl_FragColor=vec4(vColor*(.72+glow*.55),1.0-smoothstep(.42,.5,d));}`});
      this.largePoints = new THREE.Points(geometry,material);
      this.meshes.push(this.largePoints);
    } else {
      const shapes = {
        memory: () => new THREE.SphereGeometry(1,10,7), box: () => new THREE.BoxGeometry(1.65,1.65,1.65),
        diamond: () => new THREE.OctahedronGeometry(1.18,0), cluster: () => new THREE.TorusGeometry(1,.18,6,24),
      };
      const groups = new Map();
      this.nodes.forEach((node,i) => {
        const shape = node.member_count ? "cluster" : ["system","service"].includes(node.type) ? "box"
          : (node.explicit_in_degree||0)+(node.explicit_out_degree||0)>12 ? "diamond" : "memory";
        if (!groups.has(shape)) groups.set(shape,[]);
        groups.get(shape).push(i);
      });
      for (const [shape,indices] of groups) {
        const material = new THREE.MeshStandardMaterial({color:0xffffff,roughness:.36,metalness:.08,emissive:0x071018,emissiveIntensity:.26});
        const mesh = new THREE.InstancedMesh(shapes[shape](),material,indices.length);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.userData.globalIndices = indices;
        indices.forEach((id,i) => {
          const node = this.nodes[id];
          mesh.setColorAt(i,colour.setHex(colours[node.type] || colours[node.member_count?"cluster":"default"]));
        });
        this.meshes.push(mesh);
      }
    }
    for (const mesh of this.meshes) this.nodeGroup.add(mesh);
    this.updateNodes();
    this.drawHalos();
  }
  updateNodes() {
    if (this.largePoints) {
      const attribute = this.largePoints.geometry.attributes.position;
      for (let i=0; i<this.nodes.length; i++) {
        const p = this.nodes[i].coarse_position;
        attribute.setXYZ(i,p.x,p.y,p.z);
      }
      attribute.needsUpdate = true;
      this.largePoints.frustumCulled = false;
    } else for (const mesh of this.meshes) {
      mesh.userData.globalIndices.forEach((id,i) => {
        const p = this.nodes[id].coarse_position, s = this.radii[id];
        mesh.setMatrixAt(i,this.matrix.makeScale(s,s,s).setPosition(p.x,p.y,p.z));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    this.invalidate();
  }
  setSizeMetric(metric) {
    if (!this.settings || this.settings.sizeMetric === metric) return;
    this.settings.sizeMetric = metric;
    this.sizeDomain = this.metricDomain(this.nodes);
    this.radii = this.nodes.map(n => this.radius(n));
    if (this.largePoints) {
      const size = this.largePoints.geometry.attributes.size;
      this.radii.forEach((r,i) => size.setX(i,THREE.MathUtils.clamp(r*14,3,11)));
      size.needsUpdate = true;
    }
    this.updateNodes();
  }
  setEdges(edges, restart=true) {
    this.edges = edges;
    this.lastCount = null;
    this.buildEdges();
    this.drawSelectedEdges();
    if (restart) this.restartLayout();
  }
  setDiagnosticMarkers(markers) { this.diagnosticMarkers=markers; this.drawHalos(); }
  setMatches(ids) { this.matches=ids; this.drawHalos(); }
  restartLayout() {
    this.pendingPositions = null;
    this.layoutSettled = !this.nodes.length;
    if (this.paused || this.layoutSettled || this.disposed) return;
    const nodes = this.nodes.map(({id,coarse_position}) => ({id,coarse_position}));
    const edges = (this.settings.layoutEdges || this.edges).map(({source,target,kind}) => ({source,target,kind}));
    this.worker.postMessage({type:"layout", layoutId:++this.layoutId, nodes,edges,forces:this.settings.forces});
  }
  createClusterLabels(){
    this.clusterLabels.forEach(({element})=>element.remove());this.clusterLabels=[];
    const groups=new Map();for(const node of this.nodes){const key=node.member_count?node.id:node.namespace;if(!key)continue;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(node);}
    for(const [id,nodes] of groups){const cluster=this.settings?.clusters?.find(item=>item.id===id);const element=document.createElement("button");element.className="cluster-label";element.textContent=nodes[0].namespace==="/trash/"?"Trash":cluster?.label||nodes[0].label||nodes[0].namespace||id;element.title=nodes[0].member_count ? "Expand cluster" : "Fit namespace";element.onclick=()=>{if(nodes[0].member_count)this.callbacks.select?.(nodes[0]);else this.fit(nodes);};this.canvas.parentElement.appendChild(element);this.clusterLabels.push({element,nodes});}
  }
  clusterPosition(nodes){return nodes.reduce((p,n)=>{p.x+=n.coarse_position.x/nodes.length;p.y+=n.coarse_position.y/nodes.length;p.z+=n.coarse_position.z/nodes.length;return p;},{x:0,y:0,z:0});}
  updateClusterLabels(){const rect=this.canvas.getBoundingClientRect();for(const {element,nodes} of this.clusterLabels){const p=this.clusterPosition(nodes),screen=new THREE.Vector3(p.x,p.y,p.z).project(this.camera);element.hidden=screen.z < -1||screen.z>1||Math.abs(screen.x)>1||Math.abs(screen.y)>1;element.style.left=((screen.x+1)*rect.width/2)+"px";element.style.top=((1-screen.y)*rect.height/2-24)+"px";}}
  semanticAlpha(){return Math.max(0,Math.min(1,Number(this.settings?.semanticAlpha ?? 0.6)));}
  setSemanticAlpha(alpha) {
    this.settings = {...this.settings, semanticAlpha:alpha};
    for (const lines of this.edgeGroup.children) {
      if (lines.material.isLineDashedMaterial) lines.material.opacity = lines.userData.opacity * this.semanticAlpha();
    }
    for (const mesh of this.selectedEdgeGroup.children) {
      if (mesh.userData.direction === "semantic") mesh.material.opacity = .52 * this.semanticAlpha();
    }
    this.invalidate();
  }
  metricValue(n) { const metric=this.settings?.sizeMetric||"combined_bytes",value=Number(n?.[metric]);return Number.isFinite(value)&&value>0?value:0; }
  metricDomain(nodes) { const values=nodes.map(n=>Math.log1p(this.metricValue(n)));return values.length?{min:Math.min(...values),max:Math.max(...values)}:{min:0,max:0}; }
  radius(n) { const value=Math.log1p(this.metricValue(n)),domain=this.sizeDomain||{min:value,max:value},span=domain.max-domain.min;if(span<1e-9)return .34;const relative=Math.max(0,Math.min(1,(value-domain.min)/span));return .14+relative*.56; }
  // One persistent line buffer per visual layer. Layout changes only the
  // positions (and dash distances), not the geometry, material or shader.
  buildEdges() {
    this.disposeGroup(this.edgeGroup);
    this.adjacency = new Map();
    const dense = this.nodes.length > 1000;
    const styles = [
      [0x4d7894, dense ? .24 : .42], [0x50b0a0, dense ? .12 : .28], [0x7250a0, dense ? .09 : .2],
      [0x3f9f68, .32], [0x50b878, .5], [0x60c870, .72],
    ];
    const layers = styles.map(() => []);
    const limit = dense ? 2600 : 12000;
    const steps = dense ? 5 : 10;
    const buckets = [[],[],[]];
    for (const edge of this.edges) {
      const a = this.byId.get(edge.source), b = this.byId.get(edge.target);
      if (!a || !b) continue;
      const item = { a, b, edge };
      const kind = edge.kind || "explicit";
      const group = kind === "explicit" ? 0 : kind === "semantic_similarity" ? 1 : 2;
      if (group !== 2) {
        for (const node of a === b ? [a] : [a,b]) {
          if (!this.adjacency.has(node.id)) this.adjacency.set(node.id, []);
          this.adjacency.get(node.id).push(item);
        }
      }
      buckets[group].push(item);
    }
    // Inputs arrive in kind order. Share limited space 3:2:1, redistributing
    // unused slots and sampling across each bucket rather than just its head.
    const counts = [0,0,0];
    let kept = 0;
    while (kept < limit) {
      const start = kept;
      for (let k=0; k<3; k++) {
        const n = Math.min(3-k,buckets[k].length-counts[k],limit-kept);
        counts[k] += n;
        kept += n;
      }
      if (kept === start) break;
    }
    buckets.forEach((items,k) => {
      for (let i=0; i<counts[k]; i++) {
        const item = items[Math.floor(i*items.length/counts[k])];
        const {edge} = item;
        const layer = k === 1 ? (edge.similarity >= .92 ? 5 : edge.similarity >= .85 ? 4 : 3)
          : k === 2 ? (edge.kind === "shared_tag" ? 1 : 2) : 0;
        layers[layer].push(item);
      }
    });
    this.visibleEdgeCount = kept;
    layers.forEach((items, i) => {
      if (!items.length) return;
      const [color, opacity] = styles[i];
      const options = { color, transparent:true, opacity, depthWrite:false, blending:THREE.AdditiveBlending };
      const dashed = i >= 3;
      const material = dashed ? new THREE.LineDashedMaterial({ ...options, dashSize:.22, gapSize:.14,
        opacity:opacity*this.semanticAlpha() }) : new THREE.LineBasicMaterial(options);
      const geometry = new THREE.BufferGeometry();
      const count = items.length * steps * 2;
      const dynamic = (width) => new THREE.BufferAttribute(new Float32Array(count*width), width).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute("position", dynamic(3));
      if (dashed) geometry.setAttribute("lineDistance", dynamic(1));
      const lines = new THREE.LineSegments(geometry, material);
      lines.userData = { items, steps, opacity };
      // Each batch spans the graph. A sphere from an earlier tick can hide
      // the entire batch after a layout change; let the GPU clip segments.
      lines.frustumCulled = false;
      this.edgeGroup.add(lines);
    });
    this.drawEdges();
  }
  drawEdges() {
    for (const lines of this.edgeGroup.children) {
      const {items, steps} = lines.userData;
      const {position, lineDistance} = lines.geometry.attributes;
      let offset = 0;
      for (const pair of items) {
        const a = pair.a.coarse_position, b = pair.b.coarse_position;
        const dx = b.x-a.x, dy = b.y-a.y, dz = b.z-a.z;
        const arch = 2 * Math.min(2.4, Math.sqrt(dx*dx+dy*dy+dz*dz) * .22);
        let x = a.x, y = a.y, z = a.z, length = 0;
        for (let step = 1; step <= steps; step++) {
          const t = step / steps;
          const u = a.x+t*dx, v = a.y+t*dy, w = a.z+t*dz+arch*t*(1-t);
          position.setXYZ(offset, x,y,z);
          position.setXYZ(offset+1, u,v,w);
          if (lineDistance) {
            lineDistance.setX(offset,length);
            length += Math.hypot(u-x,v-y,w-z);
            lineDistance.setX(offset+1,length);
          }
          offset += 2;
          x=u; y=v; z=w;
        }
      }
      position.needsUpdate = true;
      if (lineDistance) lineDistance.needsUpdate = true;
    }
    this.invalidate();
  }
  clearSelectedEdges() {
    this.disposeGroup(this.selectedEdgeGroup);
    this.selectedEdgeGroup.userData = {incoming:0, outgoing:0, semantic:0};
  }
  // Keep the entire adjacency index, even for edges omitted from the background.
  // Share one curved tube buffer per direction and one instanced arrowhead mesh.
  drawSelectedEdges() {
    this.clearSelectedEdges();
    this.invalidate();
    const layers = {incoming:[], outgoing:[], semantic:[]};
    const colours = {incoming:0x55aee8, outgoing:0xe66b5b, semantic:0x60c870};
    for (const item of this.adjacency?.get(this.selectedId) || []) {
      const {edge} = item;
      const direction = edge.kind === "semantic_similarity" ? "semantic"
        : edge.target === this.selectedId ? "incoming" : "outgoing";
      layers[direction].push(item);
    }
    const steps = 10, sides = 5;
    for (const [direction,items] of Object.entries(layers)) {
      this.selectedEdgeGroup.userData[direction] = items.length;
      if (!items.length) continue;
      const semantic = direction === "semantic";
      const geometry = new THREE.BufferGeometry();
      const count = items.length*(steps+1)*sides;
      geometry.setAttribute("position",new THREE.BufferAttribute(new Float32Array(count*3),3).setUsage(THREE.DynamicDrawUsage));
      const index = new (count>65535 ? Uint32Array : Uint16Array)(items.length*steps*sides*6);
      let offset = 0;
      for (let k=0; k<items.length; k++) {
        for (let t=0; t<steps; t++) {
          const base = (k*(steps+1)+t)*sides;
          for (let j=0; j<sides; j++) {
            const a = base+j, b = base+(j+1)%sides;
            index[offset++]=a; index[offset++]=b; index[offset++]=a+sides;
            index[offset++]=b; index[offset++]=b+sides; index[offset++]=a+sides;
          }
        }
      }
      geometry.setIndex(new THREE.BufferAttribute(index,1));
      const material = new THREE.MeshBasicMaterial({color:colours[direction], transparent:true,
        opacity:semantic ? .52*this.semanticAlpha() : .92,depthWrite:false,blending:THREE.AdditiveBlending});
      const mesh = new THREE.Mesh(geometry,material);
      mesh.frustumCulled = false;
      this.selectedEdgeGroup.add(mesh);
      let arrows;
      if (!semantic) {
        arrows = new THREE.InstancedMesh(new THREE.ConeGeometry(.095,.28,7),material.clone(),items.length);
        arrows.frustumCulled = false;
        arrows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.add(arrows);
      }
      mesh.userData = {direction,items,arrows,steps,sides};
    }
    this.updateSelectedEdges();
  }
  updateSelectedEdges() {
    if (!this.selectedEdgeGroup.children.length) return;
    const tangent = new THREE.Vector3(), normal = new THREE.Vector3(), across = new THREE.Vector3();
    const up = new THREE.Vector3(0,1,0), rotation = new THREE.Quaternion();
    for (const mesh of this.selectedEdgeGroup.children) {
      const {direction,items,arrows,steps,sides} = mesh.userData;
      const position = mesh.geometry.attributes.position;
      let offset = 0;
      for (let i=0; i<items.length; i++) {
        const {a:source,b:target,edge} = items[i];
        const a = source.coarse_position, b = target.coarse_position;
        const dx = b.x-a.x, dy = b.y-a.y, dz = b.z-a.z;
        const length = Math.hypot(dx,dy,dz), arch = 2*Math.min(2.4,length*.22);
        const radius = direction === "semantic" ? .012+Math.max(0,(edge.similarity||.75)-.75)*.05 : .022;
        // Arcs lie in a vertical plane. Its normal stays fixed along the tube.
        if (dx || dy) normal.set(-dy,dx,0).normalize(); else normal.set(1,0,0);
        for (let j=0; j<=steps; j++) {
          const t = j/steps, x = a.x+dx*t, y = a.y+dy*t, z = a.z+dz*t+arch*t*(1-t);
          tangent.set(dx,dy,dz+arch*(1-2*t)).normalize();
          across.crossVectors(tangent,normal);
          for (let side=0; side<sides; side++) {
            const theta = side*2*Math.PI/sides, u = radius*Math.cos(theta), v = radius*Math.sin(theta);
            position.setXYZ(offset++,x+normal.x*u+across.x*v,y+normal.y*u+across.y*v,z+across.z*v);
          }
        }
        if (arrows) {
          const t = .65;
          tangent.set(dx,dy,dz+arch*(1-2*t)).normalize();
          this.matrix.makeRotationFromQuaternion(rotation.setFromUnitVectors(up,tangent));
          if (!length) this.matrix.makeScale(0,0,0);
          arrows.setMatrixAt(i,this.matrix.setPosition(a.x+dx*t,a.y+dy*t,a.z+dz*t+arch*t*(1-t)));
        }
      }
      position.needsUpdate = true;
      if (arrows) arrows.instanceMatrix.needsUpdate = true;
    }
  }
  drawHalos() {
    this.invalidate();
    const styles = {
      error: [0xd9685c, .9, () => new THREE.RingGeometry(1.24,1.34,32)],
      size: [0xa996d9, .9, () => new THREE.PlaneGeometry(.31,.31).translate(.94,.94,.06)],
      failed: [0xe0a840, .9, () => new THREE.CircleGeometry(.23,3).translate(.94,.94,.06)],
      warning: [0xe0a840, .9, () => new THREE.CircleGeometry(.23,4).translate(.94,.94,.06)],
      info: [0x8799ab, .7, () => new THREE.CircleGeometry(.14,12).translate(.94,.94,.06)],
      more: [0xe8edf1, .9, () => new THREE.CircleGeometry(.095,10).translate(1.18,.75,.07)],
      selected: [0x50b0a0, .95, () => new THREE.RingGeometry(1.42,1.53,32)],
      match: [0xe0a840, .9, () => new THREE.RingGeometry(1.63,1.72,24)],
    };
    const groups = new Map();
    const add = (kind,index) => {
      if (!groups.has(kind)) groups.set(kind,[]);
      groups.get(kind).push(index);
    };
    this.nodes.forEach(({id},index) => {
      const marker = this.diagnosticMarkers?.get(id), finding = marker?.primary;
      if (finding) {
        add(finding.severity === "error" ? "error" : finding.rule === "size_outlier" ? "size"
          : finding.rule === "embedding_failed" ? "failed" : finding.severity === "info" ? "info" : "warning",index);
        if (marker.count > 1) add("more",index);
      }
      if (this.selectedId === id) add("selected",index);
      if (this.matches?.has(id)) add("match",index);
    });
    for (const mesh of this.haloGroup.children) mesh.visible = false;
    for (const [kind,indices] of groups) {
      let mesh = this.haloGroup.getObjectByName(kind);
      if (!mesh) {
        const [color,opacity,geometry] = styles[kind];
        const material = new THREE.MeshBasicMaterial({color,opacity,transparent:true,depthWrite:false,depthTest:false});
        mesh = new THREE.InstancedMesh(geometry(),material,kind === "selected" ? 1 : this.nodes.length);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.name = kind;
        mesh.renderOrder = 2;
        mesh.frustumCulled = false;
        this.haloGroup.add(mesh);
      }
      mesh.visible = true;
      mesh.count = indices.length;
      mesh.userData.indices = indices;
    }
  }
  updateHalos() {
    for (const mesh of this.haloGroup.children) {
      if (!mesh.visible) continue;
      const {indices} = mesh.userData;
      for (let i=0; i<indices.length; i++) {
        const index = indices[i], p = this.nodes[index].coarse_position;
        const r = this.radii[index];
        this.matrix.makeRotationFromQuaternion(this.camera.quaternion).scale(this.projected.setScalar(r));
        mesh.setMatrixAt(i,this.matrix.setPosition(p.x,p.y,p.z));
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
  applyPositions(positions) {
    if (ArrayBuffer.isView(positions)) {
      if (positions.length !== 3*this.nodes.length) return;
      for (let i=0; i<this.nodes.length; i++) {
        const p = this.nodes[i].coarse_position;
        p.x=positions[3*i]; p.y=positions[3*i+1]; p.z=positions[3*i+2];
      }
    } else for (const p of positions) {
      const node = this.byId.get(p.id);
      if (node) Object.assign(node.coarse_position,{x:p.x,y:p.y,z:p.z});
    }
    this.updateNodes();
    this.drawEdges();
    this.updateSelectedEdges();
  }
  disposeGroup(group){group.traverse(child=>{if(child.isInstancedMesh)child.dispose();child.geometry?.dispose();(Array.isArray(child.material)?child.material:[child.material]).forEach(material=>material?.dispose());});group.clear();}
  clear() {
    this.layoutId++;
    this.worker.postMessage({type:"stop"});
    this.pendingPositions = null;
    this.hideHover();
    this.disposeGroup(this.nodeGroup);
    this.disposeGroup(this.edgeGroup);
    this.clearSelectedEdges();
    this.disposeGroup(this.haloGroup);
  }
  hideHover() {
    cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = this.pendingHover = null;
    this.label.hidden = true;
    this.label.textContent = "";
  }
  hit(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX-r.left, y = e.clientY-r.top;
    if (!this.meshes?.length || x<0 || y<0 || x>r.width || y>r.height) return null;
    if (!this.largePoints) {
      this.pointer.set(x/r.width*2-1, 1-y/r.height*2);
      this.raycaster.setFromCamera(this.pointer,this.camera);
      const hit = this.raycaster.intersectObjects(this.meshes)[0];
      return hit ? this.nodes[hit.object.userData.globalIndices[hit.instanceId]] : null;
    }
    // Points are screen-space sprites, not one-world-unit spheres. Mirror
    // the shader diameter in CSS pixels and use depth only to break ties.
    const sizes = this.largePoints.geometry.attributes.size.array;
    const ratio = this.renderer.getPixelRatio();
    let best = null, nearest = Infinity, depth = Infinity;
    for (let i=0; i<this.nodes.length; i++) {
      const p = this.projected.copy(this.nodes[i].coarse_position).applyMatrix4(this.camera.matrixWorldInverse);
      const z = -p.z;
      if (z<this.camera.near || z>this.camera.far) continue;
      p.applyMatrix4(this.camera.projectionMatrix);
      if (Math.abs(p.x)>1 || Math.abs(p.y)>1) continue;
      const dx = (p.x+1)*r.width/2-x, dy = (1-p.y)*r.height/2-y;
      const d = dx*dx+dy*dy;
      const radius = THREE.MathUtils.clamp(sizes[i]*14/z,2.5,12)/(2*ratio);
      const tolerance = Math.max(e.pointerType === "touch" ? 12 : 4, radius+1);
      if (d<=tolerance*tolerance && (d<nearest || (d===nearest && z<depth))) {
        nearest=d; depth=z; best=this.nodes[i];
      }
    }
    return best;
  }
  hover(e) {
    const n = this.hit(e);
    if (!n) return this.hideHover();
    const findings = this.diagnosticMarkers?.get(n.id)?.findings || [];
    this.label.textContent = [n.title||n.label||n.id,diagnosticSummary(findings)].filter(Boolean).join("\n");
    const r = this.canvas.getBoundingClientRect();
    this.label.hidden = false;
    this.label.style.left = Math.max(0,Math.min(e.clientX-r.left+14,r.width-this.label.offsetWidth-5))+"px";
    this.label.style.top = Math.max(0,Math.min(e.clientY-r.top+14,r.height-this.label.offsetHeight-5))+"px";
  }
  pick(e) {
    const node = this.hit(e);
    this.select(node?.id ?? null);
    this.callbacks.select?.(node);
  }
  select(id) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.drawHalos();
    this.drawSelectedEdges();
  }
  cameraState() {
    return {target:this.target.clone(),yaw:this.yaw,pitch:this.pitch,distance:this.distance};
  }
  restoreCamera(state) {
    this.cancelFocus();
    this.target.copy(state.target);
    this.yaw = state.yaw;
    this.pitch = state.pitch;
    this.distance = state.distance;
    this.invalidate();
  }
  zoom(distance) {
    this.distance = THREE.MathUtils.clamp(distance,2,Math.max(80,this.fitDistance*2 || 0,this.distance));
  }
  fit(nodes=this.nodes) {
    this.cancelFocus();
    this.autoFit = nodes.length ? nodes : null;
    this.invalidate();
  }
  frameNodes(nodes) {
    // Project the bounds onto the current orbit axes. Compute the distance
    // each point needs, including its depth and a margin for its glyph.
    const sy=Math.sin(this.yaw), cy=Math.cos(this.yaw), sp=Math.sin(this.pitch), cp=Math.cos(this.pitch);
    const right = new THREE.Vector3(cy,0,-sy), up = new THREE.Vector3(-sy*sp,cp,-cy*sp);
    const eye = new THREE.Vector3(sy*cp,sp,cy*cp);
    const bounds = new THREE.Box3();
    for (const n of nodes) bounds.expandByPoint(n.coarse_position);
    bounds.getCenter(this.target);
    const h = Math.tan(THREE.MathUtils.degToRad(this.camera.fov/2));
    const xScale = h*this.freeWidth/this.height, yScale = h*this.freeHeight/this.height;
    let distance = 5;
    for (const n of nodes) {
      const p = this.projected.copy(n.coarse_position).sub(this.target);
      const margin = this.largePoints ? .1 : this.radius(n)*1.6;
      distance = Math.max(distance,p.dot(eye)+margin+Math.max(
        (Math.abs(p.dot(right))+margin)/xScale,(Math.abs(p.dot(up))+margin)/yScale));
    }
    this.distance = this.fitDistance = distance;
  }
  updateFocus(now=performance.now()) {
    const tween = this.focusTween;
    const live = this.byId?.get(this.followId)?.coarse_position;
    if (!tween) {
      if (live) this.target.copy(live);
      return;
    }
    const progress = THREE.MathUtils.clamp((now-tween.startedAt)/tween.duration,0,1);
    const eased = progress*progress*(3-2*progress);
    this.target.lerpVectors(tween.fromTarget,live || tween.toTarget,eased);
    this.distance = THREE.MathUtils.lerp(tween.fromDistance,tween.toDistance,eased);
    if (progress>=1) this.focusTween=null;
  }
  cancelFocus(now=performance.now()) {
    if (this.focusTween) this.updateFocus(now);
    this.autoFit = this.focusTween = this.followId = null;
  }
  focus(node) {
    const p = this.byId?.get(node.id)?.coarse_position || node.coarse_position;
    if (!p) return;
    const now = performance.now();
    this.cancelFocus(now);
    this.followId = node.id;
    this.select(node.id);
    this.focusTween={startedAt:now, duration:matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 420,
      fromTarget:this.target.clone(),toTarget:new THREE.Vector3().copy(p),fromDistance:this.distance,
      toDistance:THREE.MathUtils.clamp(this.distance*.7,4,24)};
    this.invalidate();
  }
  resize() {
    const r = this.canvas.getBoundingClientRect();
    const width = Math.max(1,r.width), height = Math.max(1,r.height);
    if (this.width !== width || this.height !== height) {
      this.width = width;
      this.height = height;
      this.renderer.setSize(width,height,false);
    }
    const app = this.canvas.closest(".app");
    const controls = app?.querySelector(".controls")?.getBoundingClientRect();
    const inspector = app?.querySelector(".inspector")?.getBoundingClientRect();
    const legend = app?.querySelector(".legend")?.getBoundingClientRect();
    // Use the central unobscured rectangle. The optical axis stays in the
    // centre of this region even when the inspector and controls differ.
    const narrow = width<=620;
    const left = controls?.width && !narrow ? controls.right-r.left : 0;
    const top = controls?.height && narrow ? controls.bottom-r.top : 0;
    const side = inspector?.width && width>900;
    const right = side ? r.right-inspector.left : 0;
    const bottom = Math.max(legend?.height ? r.bottom-legend.top : 0,
      !side && inspector?.height ? r.bottom-inspector.top : 0);
    this.freeWidth = Math.max(width-left-right-36,50);
    this.freeHeight = Math.max(height-top-bottom-56,50);
    this.canvas.parentElement.style.setProperty("--view-x",`${(width+left-right)/2}px`);
    this.canvas.parentElement.style.setProperty("--view-y",`${(height+top-bottom)/2}px`);
    this.camera.setViewOffset(width,height,(right-left)/2,(bottom-top)/2,width,height);
    this.invalidate();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.animationFrame);
    this.observer.disconnect();
    this.listeners.abort();
    this.clear();
    this.worker.terminate();
    this.pendingPositions = null;
    this.label.remove();
    this.clusterLabels.forEach(({element}) => element.remove());
    this.clusterLabels = [];
    this.renderer.dispose();
  }
  animate() {
    if (this.disposed || this.paused || document.hidden) {
      this.animationFrame = null;
      return;
    }
    const now = performance.now();
    const data = this.pendingPositions;
    this.pendingPositions = null;
    if (data && data.layoutId === this.layoutId) {
      this.layoutSettled = data.settled;
      this.applyPositions(data.positions, data.progress);
    }
    if (this.autoFit?.length) this.frameNodes(this.autoFit);
    this.updateFocus(now);
    this.scene.fog.density = Math.min(.028,.62/this.distance);
    const cp = Math.cos(this.pitch);
    this.camera.position.set(this.target.x + Math.sin(this.yaw)*cp*this.distance,
      this.target.y + Math.sin(this.pitch)*this.distance, this.target.z + Math.cos(this.yaw)*cp*this.distance);
    this.camera.lookAt(this.target);
    this.camera.far = Math.max(80, this.distance * 5);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.updateHalos();
    this.updateClusterLabels();
    this.renderer.render(this.scene, this.camera);
    this.animationFrame = null;
    if (this.focusTween) this.invalidate();
    const dt = now - this.lastFrame;
    this.lastFrame = now;
    if (this.idle) this.frames.length = 0;
    else this.frames.push(dt);
    if (this.frames.length > 120) this.frames.shift();
    const idle = this.layoutSettled && !this.focusTween && !this.drag;
    if (now - this.lastTelemetry > 500 || idle !== this.idle || this.lastCount !== this.nodes.length) {
      this.lastCount = this.nodes.length;
      this.lastTelemetry = now;
      this.callbacks.performance?.({
        idle, fps: this.frames.length ? 1000 * this.frames.length / this.frames.reduce((a,b) => a+b, 0) : 0,
        nodes:this.nodes.length, edges:this.visibleEdgeCount, culledEdges:Math.max(0, this.edges.length-this.visibleEdgeCount),
        lod:this.largePoints ? "points" : this.distance > 24 ? "mid" : "near",
      });
    }
    this.idle = idle;
  }
  exportPng(){this.renderer.render(this.scene,this.camera);return this.canvas.toDataURL("image/png");}
}
