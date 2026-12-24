/**
 * Minimal synchronous ES2020–ES2022 runtime polyfill for older Android WebViews
 * (Chrome 74–93) and Safari 14–15.3.
 *
 * Shared between the inline `<head>` bootstrap script in `src/app/layout.tsx`
 * and the downleveled MapLibre worker built by `scripts/copy-maplibre-worker.mjs`
 * so main thread and worker expose the exact same runtime APIs.
 *
 * Polyfilled APIs (all guarded so modern browsers skip them in <0.1ms):
 * - `globalThis` (Chrome 71+, guarded for safety)
 * - `Promise.allSettled` (Chrome 76+)
 * - `String.prototype.replaceAll` (Chrome 85+)
 * - `Element`/`Document`/`DocumentFragment.prototype.replaceChildren` (Chrome 86+)
 * - `Array` / `String` / `TypedArray.prototype.at` (Chrome 92+)
 * - `Object.hasOwn` (Chrome 93+)
 */
export const MAPLIBRE_WORKER_COMPAT_REV = "es2019-2";

export function maplibreWorkerDir(version) {
  return `${version}-${MAPLIBRE_WORKER_COMPAT_REV}`;
}

export const LEGACY_JS_POLYFILL =
  '(function(){' +
  'var g=typeof globalThis!=="undefined"?globalThis:typeof self!=="undefined"?self:typeof window!=="undefined"?window:this;' +
  'if(g&&typeof g.globalThis==="undefined"){g.globalThis=g}' +
  'if(!Object.hasOwn){Object.defineProperty(Object,"hasOwn",{value:function(o,k){if(o==null)throw new TypeError("Cannot convert undefined or null to object");return Object.prototype.hasOwnProperty.call(Object(o),k)},writable:true,enumerable:false,configurable:true})}' +
  'function at(n){if(this==null)throw new TypeError("Cannot convert undefined or null to object");var o=Object(this),l=o.length>>>0;n=Math.trunc(n)||0;if(n<0)n+=l;return n<0||n>=l?undefined:o[n]}' +
  'var ps=[Array.prototype,String.prototype];' +
  'if(typeof Int8Array==="function"){var ta=Object.getPrototypeOf(Int8Array.prototype);if(ta)ps.push(ta)}' +
  'for(var i=0;i<ps.length;i++){if(ps[i]&&!ps[i].at){Object.defineProperty(ps[i],"at",{value:at,writable:true,enumerable:false,configurable:true})}}' +
  'if(!String.prototype.replaceAll){Object.defineProperty(String.prototype,"replaceAll",{value:function(s,r){if(this==null)throw new TypeError("String.prototype.replaceAll called on null or undefined");if(s instanceof RegExp){if(!s.global)throw new TypeError("replaceAll must be called with a global RegExp");return String(this).replace(s,r)}return String(this).replace(new RegExp(String(s).replace(/[.*+?^${}()|[\\]\\\\]/g,"\\\\$&"),"g"),r)},writable:true,enumerable:false,configurable:true})}' +
  'if(typeof Promise==="function"&&!Promise.allSettled){Object.defineProperty(Promise,"allSettled",{value:function(it){return Promise.all(Array.from(it,function(p){return Promise.resolve(p).then(function(v){return{status:"fulfilled",value:v}},function(e){return{status:"rejected",reason:e}})}))},writable:true,enumerable:false,configurable:true})}' +
  'function rc(){var d=this.ownerDocument||this,f=d.createDocumentFragment();for(var j=0;j<arguments.length;j++){var c=arguments[j];f.appendChild(typeof Node==="function"&&c instanceof Node?c:d.createTextNode(String(c)))}while(this.lastChild)this.removeChild(this.lastChild);this.appendChild(f)}' +
  'var rps=[];' +
  'if(typeof Element==="function")rps.push(Element.prototype);' +
  'if(typeof Document==="function")rps.push(Document.prototype);' +
  'if(typeof DocumentFragment==="function")rps.push(DocumentFragment.prototype);' +
  'for(var k=0;k<rps.length;k++){if(rps[k]&&!rps[k].replaceChildren){Object.defineProperty(rps[k],"replaceChildren",{value:rc,writable:true,enumerable:false,configurable:true})}}' +
  '})();';
