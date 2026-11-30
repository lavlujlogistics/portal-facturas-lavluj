'use strict';
/* Portal de Facturas Lavluj — lógica de pantalla (sin frameworks). */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const dinero = (n) => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let token = localStorage.getItem('pf_token') || '';
let yo = null;
let clientesCache = [];

async function api(ruta, cuerpo = {}) {
  const resp = await fetch(ruta, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...cuerpo, token }),
  });
  const datos = await resp.json().catch(() => ({}));
  if (!resp.ok || datos.ok === false) throw new Error(datos.error || `Error ${resp.status}`);
  return datos;
}

function mostrarError(form, e) {
  const p = $('p.error', form);
  if (p) { p.textContent = e.message; p.hidden = false; }
}
function ocultarError(form) {
  const p = $('p.error', form);
  if (p) p.hidden = true;
}

// ---------- acceso ----------
async function iniciar() {
  if (token) {
    try {
      const r = await api('/api/me');
      entrar(r.usuario);
      return;
    } catch { token = ''; localStorage.removeItem('pf_token'); }
  }
  const est = await api('/api/estadoregistro');
  $('#form-registro-inicial').hidden = est.hayUsuarios;
  $('#form-login').hidden = !est.hayUsuarios;
}

$('#form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault(); ocultarError(ev.target);
  const f = new FormData(ev.target);
  try {
    const r = await api('/api/login', { email: f.get('email'), password: f.get('password') });
    token = r.token; localStorage.setItem('pf_token', token);
    entrar(r.usuario);
  } catch (e) { mostrarError(ev.target, e); }
});

$('#form-registro-inicial').addEventListener('submit', async (ev) => {
  ev.preventDefault(); ocultarError(ev.target);
  const f = new FormData(ev.target);
  try {
    const r = await api('/api/registroinicial', { nombre: f.get('nombre'), email: f.get('email'), password: f.get('password') });
    token = r.token; localStorage.setItem('pf_token', token);
    entrar(r.usuario);
  } catch (e) { mostrarError(ev.target, e); }
});

$('#btn-salir').addEventListener('click', async () => {
  try { await api('/api/logout'); } catch { /* da igual */ }
  token = ''; yo = null; localStorage.removeItem('pf_token');
  location.reload();
});

function entrar(usuario) {
  yo = usuario;
  $('#vista-acceso').hidden = true;
  $('#vista-portal').hidden = false;
  $('#usuario-nombre').textContent = `${usuario.nombre} (${usuario.email})`;
  const rol = $('#usuario-rol');
  rol.textContent = usuario.rol === 'admin' ? 'Administrador' : 'Facturista';
  $$('.solo-admin').forEach((el) => { el.hidden = usuario.rol !== 'admin'; });
  cargarClientes().then(() => { cargarFacturas(); });
  if (usuario.rol === 'admin') { cargarUsuarios(); cargarBitacora(); }
  cargarConfig();
}

// ---------- navegación ----------
$$('.tab-main').forEach((b) => b.addEventListener('click', () => {
  $$('.tab-main').forEach((x) => x.classList.toggle('activa', x === b));
  $$('.vista-main').forEach((v) => { v.hidden = v.id !== b.dataset.vista; });
  if (b.dataset.vista === 'v-facturas') cargarFacturas();
  if (b.dataset.vista === 'v-clientes') cargarClientes();
  if (b.dataset.vista === 'v-bitacora') cargarBitacora();
  if (b.dataset.vista === 'v-config') cargarConfig();
}));

function irA(vista) {
  $(`.tab-main[data-vista="${vista}"]`).click();
}

// ---------- clientes ----------
async function cargarClientes() {
  const r = await api('/api/clientes');
  clientesCache = r.clientes;
  const sel = $('#select-cliente');
  const previo = sel.value;
  sel.innerHTML = '<option value="">— Selecciona el cliente —</option>' +
    clientesCache.filter((c) => c.activo).map((c) => `<option value="${c.id}">${esc(c.razonSocial)} (${esc(c.rfc)})</option>`).join('');
  if (previo) sel.value = previo;
  const tabla = $('#tabla-clientes');
  $('#sin-clientes').hidden = clientesCache.length > 0;
  tabla.innerHTML = '<thead><tr><th>Razón social</th><th>RFC</th><th>Régimen</th><th>CP fiscal</th><th>Correo</th><th></th></tr></thead><tbody>' +
    clientesCache.map((c) => `<tr><td>${esc(c.razonSocial)}</td><td>${esc(c.rfc)}</td><td>${esc(c.regimenFiscal)}</td><td>${esc(c.codigoPostal)}</td><td>${esc(c.email)}</td>
      <td><button class="btn chico" onclick="editarCliente(${c.id})">Editar</button></td></tr>`).join('') + '</tbody>';
}

window.editarCliente = (id) => {
  const c = clientesCache.find((x) => x.id === id);
  if (!c) return;
  const form = $('#form-cliente');
  form.id.value = c.id;
  form.razonSocial.value = c.razonSocial;
  form.rfc.value = c.rfc;
  form.rfc.disabled = true;
  form.regimenFiscal.value = c.regimenFiscal;
  form.codigoPostal.value = c.codigoPostal;
  form.email.value = c.email;
  form.scrollIntoView({ behavior: 'smooth' });
};

$('#form-cliente').addEventListener('submit', async (ev) => {
  ev.preventDefault(); ocultarError(ev.target);
  const f = new FormData(ev.target);
  const cuerpo = { razonSocial: f.get('razonSocial'), rfc: f.get('rfc'), regimenFiscal: f.get('regimenFiscal'), codigoPostal: f.get('codigoPostal'), email: f.get('email') };
  try {
    if (f.get('id')) await api('/api/editarcliente', { ...cuerpo, id: Number(f.get('id')) });
    else await api('/api/crearcliente', cuerpo);
    ev.target.reset(); ev.target.id.value = ''; ev.target.rfc.disabled = false;
    cargarClientes();
  } catch (e) { mostrarError(ev.target, e); }
});

// ---------- conceptos y totales en vivo ----------
function filaConcepto(c = {}) {
  const div = document.createElement('div');
  div.className = 'archivo-fila concepto-fila';
  div.innerHTML = `
    <input name="descripcion" placeholder="Descripción *" required maxlength="300" style="flex:2;min-width:180px" value="${esc(c.descripcion || '')}">
    <input name="cantidad" type="number" step="0.01" min="0.01" required style="width:90px" value="${c.cantidad ?? 1}" title="Cantidad">
    <input name="valorUnitario" type="number" step="0.01" min="0" required style="width:120px" value="${c.valorUnitario ?? ''}" placeholder="Valor unit. *" title="Valor unitario">
    <input name="claveProdServ" maxlength="8" style="width:110px" value="${esc(c.claveProdServ || '78101800')}" title="Clave producto/servicio SAT">
    <input name="claveUnidad" maxlength="3" style="width:70px" value="${esc(c.claveUnidad || 'E48')}" title="Clave unidad SAT">
    <button type="button" class="btn chico peligro">Quitar</button>`;
  $('button', div).addEventListener('click', () => { div.remove(); recalcular(); });
  $$('input', div).forEach((i) => i.addEventListener('input', recalcular));
  return div;
}

function leerConceptos() {
  return $$('.concepto-fila').map((div) => ({
    descripcion: $('input[name=descripcion]', div).value.trim(),
    cantidad: Number($('input[name=cantidad]', div).value) || 0,
    valorUnitario: Number($('input[name=valorUnitario]', div).value) || 0,
    claveProdServ: $('input[name=claveProdServ]', div).value.trim() || '78101800',
    claveUnidad: $('input[name=claveUnidad]', div).value.trim() || 'E48',
  }));
}

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
function recalcular() {
  const conceptos = leerConceptos();
  const subtotal = r2(conceptos.reduce((s, c) => s + r2(c.cantidad * c.valorUnitario), 0));
  const iva = r2(conceptos.reduce((s, c) => s + r2(r2(c.cantidad * c.valorUnitario) * 0.16), 0));
  const retIva = r2(conceptos.reduce((s, c) => s + r2(r2(c.cantidad * c.valorUnitario) * 0.04), 0));
  const retIsr = r2(conceptos.reduce((s, c) => s + r2(r2(c.cantidad * c.valorUnitario) * 0.0125), 0));
  const total = r2(subtotal + iva - retIva - retIsr);
  $('#totales-vivos').innerHTML =
    `<dt>Subtotal</dt><dd>${dinero(subtotal)}</dd><dt>IVA 16%</dt><dd>${dinero(iva)}</dd>` +
    `<dt>Ret. IVA 4%</dt><dd>− ${dinero(retIva)}</dd><dt>Ret. ISR 1.25%</dt><dd>− ${dinero(retIsr)}</dd>` +
    `<dt>Total</dt><dd><strong>${dinero(total)} MXN</strong></dd>`;
}

$('#btn-agregar-concepto').addEventListener('click', () => {
  $('#conceptos-lista').appendChild(filaConcepto());
  recalcular();
});

$('#btn-limpiar-factura').addEventListener('click', () => {
  const form = $('#form-factura');
  form.reset(); form.id.value = '';
  $('#titulo-form-factura').textContent = 'Nueva factura de ingreso';
  $('#btn-guardar-factura').textContent = 'Guardar factura (borrador)';
  $('#conceptos-lista').innerHTML = '';
  $('#conceptos-lista').appendChild(filaConcepto());
  form.fecha.value = new Date().toISOString().slice(0, 10);
  recalcular();
});

$('#form-factura').addEventListener('submit', async (ev) => {
  ev.preventDefault(); ocultarError(ev.target);
  const f = new FormData(ev.target);
  const cuerpo = {
    clienteId: Number(f.get('clienteId')), fecha: f.get('fecha'), formaPago: f.get('formaPago'),
    metodoPago: f.get('metodoPago'), usoCfdi: f.get('usoCfdi'), conceptos: leerConceptos(),
  };
  try {
    const id = f.get('id');
    const r = id ? await api('/api/editarfactura', { ...cuerpo, id: Number(id) }) : await api('/api/crearfactura', cuerpo);
    const exito = $('p.exito', ev.target);
    exito.textContent = `Factura ${r.factura.folioCompleto} guardada como borrador por ${dinero(r.factura.total)} MXN. Quedó registrada a tu nombre.`;
    exito.hidden = false;
    $('#btn-limpiar-factura').click();
    exito.hidden = false;
    cargarFacturas();
  } catch (e) { mostrarError(ev.target, e); }
});

// ---------- facturas ----------
async function cargarFacturas() {
  const estatus = $('#filtro-estatus').value;
  const r = await api('/api/facturas', estatus ? { estatus } : {});
  const tabla = $('#tabla-facturas');
  $('#sin-facturas').hidden = r.facturas.length > 0;
  tabla.innerHTML = '<thead><tr><th>Folio</th><th>Cliente</th><th>Fecha</th><th>Total</th><th>Estatus</th><th>Creada por</th><th>UUID</th><th></th></tr></thead><tbody>' +
    r.facturas.map((f) => `<tr>
      <td><strong>${esc(f.folioCompleto)}</strong></td>
      <td>${esc(f.cliente ? f.cliente.razonSocial : '')}</td>
      <td>${esc(f.fecha)}</td><td>${dinero(f.total)}</td>
      <td><span class="estatus ${f.estatus}">${f.estatus}</span></td>
      <td>${esc(f.creadoPor)}</td>
      <td style="font-size:.75rem">${esc(f.uuid || '—')}</td>
      <td><button class="btn chico" onclick="verFactura(${f.id})">Ver</button></td></tr>`).join('') + '</tbody>';
}
$('#filtro-estatus').addEventListener('change', cargarFacturas);

window.verFactura = async (id) => {
  const r = await api('/api/factura', { id });
  const f = r.factura;
  const det = $('#detalle-factura');
  det.hidden = false;
  const nombreTipo = { carta_porte: 'Carta Porte 3.1', nota_credito: 'Nota de crédito', complemento_pago: 'Complemento de pago' };
  det.innerHTML = `
    <h3>Factura ${esc(f.folioCompleto)} — ${esc(f.cliente.razonSocial)} (${esc(f.cliente.rfc)})</h3>
    <dl class="datos">
      <dt>Estatus</dt><dd><span class="estatus ${f.estatus}">${f.estatus}</span></dd>
      <dt>Fecha</dt><dd>${esc(f.fecha)} · Forma ${esc(f.formaPago)} · Método ${esc(f.metodoPago)} · Uso ${esc(f.usoCfdi)}</dd>
      <dt>Subtotal</dt><dd>${dinero(f.subtotal)}</dd>
      <dt>IVA 16%</dt><dd>${dinero(f.iva)}</dd>
      <dt>Ret. IVA 4%</dt><dd>− ${dinero(f.retIva)}</dd>
      <dt>Ret. ISR 1.25%</dt><dd>− ${dinero(f.retIsr)}</dd>
      <dt>Total</dt><dd><strong>${dinero(f.total)} MXN</strong></dd>
      <dt>Creada por</dt><dd>${esc(f.creadoPor)} · ${esc(f.creadoEn)} UTC</dd>
      ${f.timbradoPor ? `<dt>Timbrada por</dt><dd>${esc(f.timbradoPor)} · ${esc(f.timbradoEn)} UTC</dd>` : ''}
      ${f.uuid ? `<dt>UUID</dt><dd>${esc(f.uuid)}</dd>` : ''}
      ${f.canceladoPor ? `<dt>Cancelada por</dt><dd>${esc(f.canceladoPor)} · ${esc(f.canceladoEn)} UTC · Motivo ${esc(f.motivoCancelacion)}</dd>` : ''}
    </dl>
    <h4>Conceptos</h4>
    <div class="tabla-wrap"><table><thead><tr><th>Descripción</th><th>Cant.</th><th>Valor unit.</th><th>Importe</th></tr></thead><tbody>
    ${r.conceptos.map((c) => `<tr><td>${esc(c.descripcion)}</td><td>${c.cantidad}</td><td>${dinero(c.valorUnitario)}</td><td>${dinero(c.importe)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="acciones-doc">
      <a class="btn chico" href="/api/facturas/${f.id}/xml?token=${token}" download>Descargar XML</a>
      ${f.estatus === 'borrador' ? `<button class="btn chico" onclick="editarFactura(${f.id})">Editar</button>
      <button class="btn chico primario" style="width:auto" onclick="timbrarFactura(${f.id})">Timbrar con Facter</button>` : ''}
      ${f.estatus !== 'cancelada' ? `<label>Motivo SAT
        <select id="motivo-cancel-${f.id}"><option value="01">01 — Con errores, con relación</option><option value="02">02 — Con errores, sin relación</option><option value="03">03 — No se llevó a cabo la operación</option><option value="04">04 — Operación nominativa en factura global</option></select></label>
      <button class="btn chico peligro" onclick="cancelarFactura(${f.id})">Cancelar factura</button>` : ''}
    </div>
    <p class="error" id="error-detalle" hidden></p>
    <h4>Complementos</h4>
    ${r.complementos.length ? `<ul class="avisos">${r.complementos.map((c) => `<li>${esc(nombreTipo[c.tipo])} · ${esc(c.fecha)}${c.tipo !== 'carta_porte' ? ` · ${dinero(c.monto)}` : ''} · registrado por ${esc(c.creadoPor)}<span class="fecha">${esc(c.creadoEn)} UTC</span></li>`).join('')}</ul>` : '<p class="vacio">Sin complementos.</p>'}
    <div class="fila" style="display:flex;gap:14px;flex-wrap:wrap">
      <form class="form" onsubmit="return agregarComplemento(event, ${f.id}, 'nota_credito')">
        <h4>Nota de crédito</h4>
        <label>Monto <span class="req">*</span> <input type="number" name="monto" step="0.01" min="0.01" required></label>
        <label>Fecha <input type="date" name="fecha"></label>
        <button class="btn chico" type="submit">Registrar</button>
      </form>
      <form class="form" onsubmit="return agregarComplemento(event, ${f.id}, 'complemento_pago')">
        <h4>Complemento de pago</h4>
        <label>Monto <span class="req">*</span> <input type="number" name="monto" step="0.01" min="0.01" required></label>
        <label>Fecha <input type="date" name="fecha"></label>
        <button class="btn chico" type="submit">Registrar</button>
      </form>
    </div>
    ${f.estatus === 'borrador' ? `
    <form class="form ancho" onsubmit="return agregarCartaPorte(event, ${f.id})">
      <h4>Carta Porte 3.1 (captura)</h4>
      <div class="fila">
        <label>Origen — RFC <input name="origenRfc" maxlength="13" style="text-transform:uppercase"></label>
        <label>Origen — CP <input name="origenCp" maxlength="5"></label>
        <label>Origen — Estado <input name="origenEstado" maxlength="3" placeholder="SON"></label>
      </div>
      <div class="fila">
        <label>Destino — RFC <input name="destinoRfc" maxlength="13" style="text-transform:uppercase"></label>
        <label>Destino — CP <input name="destinoCp" maxlength="5"></label>
        <label>Destino — Estado <input name="destinoEstado" maxlength="3" placeholder="AZ"></label>
        <label>Distancia total (km) <input name="distancia" type="number" step="0.01" min="0"></label>
      </div>
      <div class="fila">
        <label>Mercancía <input name="mercDescripcion" maxlength="200" placeholder="Descripción"></label>
        <label>Peso bruto total (kg) <input name="peso" type="number" step="0.01" min="0"></label>
      </div>
      <div class="fila">
        <label>Placa <input name="placa" maxlength="20"></label>
        <label>Año modelo <input name="anio" maxlength="4"></label>
        <label>Aseguradora <input name="aseguradora" maxlength="120"></label>
        <label>Póliza <input name="poliza" maxlength="60"></label>
      </div>
      <div class="fila">
        <label>Operador <input name="operadorNombre" maxlength="120"></label>
        <label>Operador RFC <input name="operadorRfc" maxlength="13" style="text-transform:uppercase"></label>
        <label>Licencia <input name="operadorLicencia" maxlength="40"></label>
      </div>
      <button class="btn chico" type="submit">Guardar Carta Porte</button>
    </form>` : ''}
    <h4>Historial de esta factura</h4>
    <ul class="avisos">${r.historial.map((h) => `<li><strong>${esc(h.accion)}</strong> — ${esc(h.detalle)}<span class="fecha">${esc(h.usuario)} · ${esc(h.creadoEn)} UTC</span></li>`).join('') || '<li>Sin movimientos.</li>'}</ul>`;
  det.scrollIntoView({ behavior: 'smooth' });
};

function errorDetalle(msg) {
  const p = $('#error-detalle');
  if (p) { p.textContent = msg; p.hidden = false; }
}

window.timbrarFactura = async (id) => {
  if (!confirm('¿Timbrar esta factura con Facter? Se consume un timbre del paquete de la API.')) return;
  try {
    const r = await api('/api/timbrar', { id });
    alert(`Factura timbrada. UUID: ${r.factura.uuid}`);
    cargarFacturas(); verFactura(id);
  } catch (e) { errorDetalle(e.message); }
};

window.cancelarFactura = async (id) => {
  const motivo = $(`#motivo-cancel-${id}`).value;
  if (!confirm(`¿Cancelar esta factura con el motivo SAT ${motivo}? La cancelación queda registrada a tu nombre en la bitácora.`)) return;
  try {
    await api('/api/cancelar', { id, motivo });
    cargarFacturas(); verFactura(id);
  } catch (e) { errorDetalle(e.message); }
};

window.editarFactura = async (id) => {
  const r = await api('/api/factura', { id });
  const f = r.factura;
  const form = $('#form-factura');
  form.id.value = f.id;
  form.clienteId.value = f.clienteId;
  form.fecha.value = f.fecha;
  form.formaPago.value = f.formaPago;
  form.metodoPago.value = f.metodoPago;
  form.usoCfdi.value = f.usoCfdi;
  $('#titulo-form-factura').textContent = `Editar factura ${f.folioCompleto} (borrador)`;
  $('#btn-guardar-factura').textContent = 'Guardar cambios';
  $('#conceptos-lista').innerHTML = '';
  r.conceptos.forEach((c) => $('#conceptos-lista').appendChild(filaConcepto(c)));
  recalcular();
  irA('v-nueva');
};

window.agregarComplemento = (ev, facturaId, tipo) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  api('/api/crearcomplemento', { facturaId, tipo, monto: Number(f.get('monto')), fecha: f.get('fecha') || undefined })
    .then(() => verFactura(facturaId))
    .catch((e) => alert(e.message));
  return false;
};

window.agregarCartaPorte = (ev, facturaId) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const hoy = new Date().toISOString().slice(0, 10);
  const datos = {
    ubicaciones: [
      { tipo: 'Origen', rfc: (f.get('origenRfc') || '').toUpperCase(), codigoPostal: f.get('origenCp'), estado: f.get('origenEstado'), fechaHora: `${hoy}T08:00:00` },
      { tipo: 'Destino', rfc: (f.get('destinoRfc') || '').toUpperCase(), codigoPostal: f.get('destinoCp'), estado: f.get('destinoEstado'), fechaHora: `${hoy}T18:00:00` },
    ],
    mercanciasLista: [{ descripcion: f.get('mercDescripcion'), cantidad: 1, claveUnidad: 'E48', pesoKg: Number(f.get('peso')) || 0 }],
    pesoBrutoTotal: Number(f.get('peso')) || 0,
    totalDistRec: Number(f.get('distancia')) || 0,
    transporte: { permSCT: 'TPAF01', numPermisoSCT: '', configVehicular: 'C2', placaVM: f.get('placa'), anioModelo: f.get('anio'), aseguradora: f.get('aseguradora'), poliza: f.get('poliza') },
    operador: { nombre: f.get('operadorNombre'), rfc: (f.get('operadorRfc') || '').toUpperCase(), licencia: f.get('operadorLicencia') },
  };
  api('/api/crearcomplemento', { facturaId, tipo: 'carta_porte', datos })
    .then(() => verFactura(facturaId))
    .catch((e) => alert(e.message));
  return false;
};

// ---------- usuarios (admin) ----------
async function cargarUsuarios() {
  const r = await api('/api/usuarios');
  $('#tabla-usuarios').innerHTML = '<thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Activo</th><th>Desde</th><th></th></tr></thead><tbody>' +
    r.usuarios.map((u) => `<tr><td>${esc(u.nombre)}</td><td>${esc(u.email)}</td><td>${u.rol === 'admin' ? 'Administrador' : 'Facturista'}</td>
      <td>${u.activo ? 'Sí' : 'No'}</td><td>${esc(u.creadoEn)}</td>
      <td>${u.id !== yo.id ? `<button class="btn chico ${u.activo ? 'peligro' : ''}" onclick="cambiarActivo(${u.id}, ${u.activo ? 'false' : 'true'})">${u.activo ? 'Desactivar' : 'Activar'}</button>` : ''}</td></tr>`).join('') + '</tbody>';
}

window.cambiarActivo = async (id, activo) => {
  try { await api('/api/usuarioactivo', { id, activo }); cargarUsuarios(); }
  catch (e) { alert(e.message); }
};

$('#form-usuario').addEventListener('submit', async (ev) => {
  ev.preventDefault(); ocultarError(ev.target);
  const f = new FormData(ev.target);
  try {
    await api('/api/crearusuario', { nombre: f.get('nombre'), email: f.get('email'), password: f.get('password'), rol: f.get('rol') });
    ev.target.reset();
    const exito = $('p.exito', ev.target);
    exito.textContent = 'Usuario creado. Ya puede entrar con su correo y contraseña.';
    exito.hidden = false;
    cargarUsuarios();
  } catch (e) { mostrarError(ev.target, e); }
});

// ---------- bitácora (admin) ----------
async function cargarBitacora() {
  if (!yo || yo.rol !== 'admin') return;
  const r = await api('/api/bitacora');
  $('#sin-bitacora').hidden = r.bitacora.length > 0;
  $('#tabla-bitacora').innerHTML = '<thead><tr><th>Fecha/hora (UTC)</th><th>Usuario</th><th>Acción</th><th>Entidad</th><th>Detalle</th></tr></thead><tbody>' +
    r.bitacora.map((b) => `<tr><td>${esc(b.creadoEn)}</td><td>${esc(b.usuario)}</td><td><strong>${esc(b.accion)}</strong></td><td>${esc(b.entidad)} ${b.entidadId ?? ''}</td><td>${esc(b.detalle)}</td></tr>`).join('') + '</tbody>';
}

// ---------- configuración ----------
async function cargarConfig() {
  const r = await api('/api/configuracion');
  $('#config-emisor').innerHTML =
    `<dt>Razón social</dt><dd>${esc(r.emisor.razonSocial)}</dd><dt>RFC</dt><dd>${esc(r.emisor.rfc)}</dd>` +
    `<dt>Régimen fiscal</dt><dd>${esc(r.emisor.regimenFiscal)}</dd><dt>Código postal</dt><dd>${esc(r.emisor.codigoPostal)}</dd>` +
    `<dt>Certificado CSD</dt><dd>${esc(r.emisor.certificado)}</dd>`;
  const f = r.facter;
  $('#config-facter').innerHTML = !f.configurado
    ? '<dt>Estado</dt><dd>Sin llave de API configurada en el servidor: el timbrado está deshabilitado y las facturas quedan en borrador.</dd>'
    : `<dt>Estado</dt><dd>Llave configurada</dd><dt>Saldo de timbres (API)</dt><dd>${f.saldo === null ? ('No disponible' + (f.error ? ` (${esc(f.error)})` : '')) : f.saldo}</dd>`;
}

// Arranque
$('#conceptos-lista').appendChild(filaConcepto());
$('#form-factura').fecha.value = new Date().toISOString().slice(0, 10);
recalcular();
iniciar();
