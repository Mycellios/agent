// Injected as fixed JXA source into the same one-shot process as the cursor.
// Only the requested label crosses the bridge. The accessibility tree stays local.
export const macNamedControl = String.raw`
  function namedControl() {
    const ws = $.NSWorkspace.sharedWorkspace;
    const front = ws.frontmostApplication;
    if (!front) return "denied";
    const bundle = ObjC.unwrap(front.bundleIdentifier);
    const browser = ["com.google.Chrome","com.apple.Safari","com.microsoft.edgemac","org.mozilla.firefox",
      "com.brave.Browser","com.vivaldi.Vivaldi","com.operasoftware.Opera","company.thebrowser.Browser"].includes(bundle);
    const native = ["com.apple.calculator","com.apple.TextEdit","com.apple.finder","com.apple.Preview",
      "com.apple.Photos","com.apple.Maps","com.apple.iCal","com.apple.Notes"].includes(bundle);
    if (!browser && !native) return "denied";
    const pid=front.processIdentifier, app = $.AXUIElementCreateApplication(pid);
    const win = attribute(app,"AXFocusedWindow");
    const val = (e,k) => { const a=attribute(e,k); return a == null ? null : ObjC.unwrap(a); };
    if (!win || val(win,"AXSubrole")!=="AXStandardWindow") return "denied";
    function sameWindow() {
      const current=ws.frontmostApplication, w=attribute(app,"AXFocusedWindow");
      return current && current.processIdentifier===pid && w && $.CFEqual(win,w);
    }
    const normalize = s => s.normalize("NFKD").replace(/[\u0300-\u036f]/g,"").trim().toLowerCase().replace(/\s+/g," ");
    const wanted=normalize(req.label), fill=req.action==="fill";
    const sensitive = /\b(send|submit|post|share|publish|enviar|publicar|compartir|pay\w*|buy|purchase|checkout|transfer\w*|order|pagar|comprar|reservar|pedido|confirm\w*|accept|aceptar|allow|permitir|autorizar|agree|ok|yes|si|continue|continuar|save|guardar|apply|aplicar|eliminar|borrar|papelera|quitar|delete|trash|remove|reset|install\w*|instalar|download|descargar|upload|subir|ejecutar|run|login|sign|sesion|acceder|password|contrasena|clave|pin|codigo|code|token|secret\w*|tarjeta|card|cvv|iban|bank|banco|billing|wallet|suscri\w*|subscribe|permission\w*|permiso\w*|cancel\w*|erase|overwrite|replace|reemplazar)\b/;
    if (!wanted || sensitive.test(wanted)) return "denied";
    const roles=fill ? ["AXTextField","AXTextArea","AXComboBox"] :
      ["AXButton","AXLink","AXRadioButton","AXCheckBox","AXDisclosureTriangle","AXTab"];
    let blocked=false;
    function matches(e) {
      const title=attribute(e,"AXTitleUIElement");
      const linked=title && val(title,"AXRole")==="AXStaticText" ? val(title,"AXValue") : null;
      const names=[val(e,"AXTitle"),val(e,"AXDescription"),linked,val(e,"AXPlaceholderValue"),val(e,"AXHelp")]
        .filter(s=>typeof s==="string" && s.trim()).map(normalize);
      if (!names.length || names[0]!==wanted) return false;
      // Distinguish a missing name from a forbidden or unavailable target.
      blocked=true;
      if (!roles.includes(val(e,"AXRole")) || !val(e,"AXEnabled") || val(e,"AXSubrole")==="AXSecureTextField") return false;
      if (names.some(s=>sensitive.test(s) || /[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(s))) return false;
      if (val(e,"AXRole")==="AXLink") {
        const url=attribute(e,"AXURL");
        if (!url || !/^https?:$/i.test(String(ObjC.unwrap(url.scheme))+":")) return false;
      }
      if (fill && val(e,"AXValue")!=="") return false;
      blocked=false;
      return true;
    }
    function center(e) {
      const p=attribute(e,"AXPosition"), b=attribute(e,"AXSize");
      const origin=$.NSMutableData.dataWithLength(16), box=$.NSMutableData.dataWithLength(16);
      if (!p || !b || !$.AXValueGetValue(p,1,origin.mutableBytes) || !$.AXValueGetValue(b,2,box.mutableBytes)) return null;
      const pos=$.NSValue.valueWithBytesObjCType(origin.bytes,"{CGPoint=dd}").pointValue;
      const dim=$.NSValue.valueWithBytesObjCType(box.bytes,"{CGSize=dd}").sizeValue;
      const x=pos.x+dim.width/2, y=pos.y+dim.height/2;
      if (!(dim.width>0 && dim.height>0 && x>=0 && x<size.width && y>=0 && y<size.height)) return null;
      const hit=Ref();
      if ($.AXUIElementCopyElementAtPosition($.AXUIElementCreateSystemWide(),x,y,hit)!==0) return null;
      let current=ObjC.castRefToObject(hit[0]);
      for(let i=0;i<5 && current;i++) {
        if ($.CFEqual(current,e)) return $.CGPointMake(x,y);
        if (!["AXStaticText","AXImage","AXGroup"].includes(val(current,"AXRole"))) break;
        current=attribute(current,"AXParent");
      }
      return null;
    }
    const queue=[{e:win,content:native}];
    let found, hasContent=native;
    for(let i=0;i<queue.length;i++){
      if (i%32===0 && (interrupted() || !sameWindow())) return "interrupted";
      const e=queue[i].e, role=val(e,"AXRole");
      const content=queue[i].content || role==="AXWebArea";
      if (content) hasContent=true;
      if (["AXSheet","AXDialog","AXMenu","AXMenuBar"].includes(role)) continue;
      if (content && roles.includes(role) && matches(e)) {
        const location=center(e);
        if (location) {
          if (found) return "denied";
          found=e;
          point=location;
        }
      }
      if (blocked) return "denied";
      const children=attribute(e,"AXVisibleChildren") || attribute(e,"AXChildren");
      if (!children) continue;
      if (queue.length+Number(children.count)>1600) return "denied";
      for(let j=0;j<children.count;j++) queue.push({e:children.objectAtIndex(j),content});
    }
    if (!found) return hasContent ? "missing" : "denied";
    if (!sameWindow() || !showCursor() || interrupted() || !sameWindow()) return "interrupted";
    // Give WindowServer time to retire the cursor panel before the hit test.
    if (browser) delay(0.06);
    const next=center(found), current=$.CGDisplayBounds($.CGMainDisplayID()).size;
    const owner=attribute(found,"AXWindow");
    if (!owner || !$.CFEqual(owner,win) || !next || next.x!==point.x || next.y!==point.y ||
        Number($.NSScreen.screens.count)!==1 || current.width!==size.width || current.height!==size.height ||
        !matches(found)) return "failed";
    if (interrupted() || !sameWindow()) return "interrupted";
    // Chromium can acknowledge AXPress/AXFocused without dispatching an event.
    // Only click the center just hit-tested against the exact same AX element.
    if (browser) {
      mouse(1); try { delay(0.045); } finally { mouse(2); }
      if (!fill) return "approved";
      origin={x:point.x,y:size.height-point.y};
      delay(0.12);
    } else if (!fill) return $.AXUIElementPerformAction(found,$("AXPress"))===0 ? "approved" : "failed";
    if (!browser && $.AXUIElementSetAttributeValue(found,$("AXFocused"),$.kCFBooleanTrue)!==0) return "failed";
    const field=attribute(app,"AXFocusedUIElement");
    if (!field || !$.CFEqual(field,found) || !matches(found) || !sameWindow() || interrupted()) return "interrupted";
    if ($.AXUIElementSetAttributeValue(found,$("AXValue"),$(req.text))!==0) return "failed";
    if (browser) delay(0.12);
    return val(found,"AXValue")===req.text ? "approved" : "failed";
  }
  if (req.action==="activate" || req.action==="fill") return namedControl();
`;
