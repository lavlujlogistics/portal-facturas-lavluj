'use strict';
/**
 * Portal de Facturas Lavluj Logistics — servidor.
 *
 * Facturación CFDI de ingreso de LAVLUJ LOGISTICS (RFC LLO120621HK6) con:
 *  - Usuarios con correo + contraseña (hash bcrypt) y roles admin/facturista.
 *    La primera cuenta se crea desde la página y queda como administrador;
 *    después el registro público se cierra y solo el admin crea usuarios.
 *  - Catálogo de clientes, facturas serie A con folio consecutivo, XML CFDI 4.0
 *    descargable, complementos (Carta Porte 3.1, nota de crédito, pago).
 *  - BITÁCORA: cada factura guarda quién la creó, timbró y canceló, y hay una
 *    bitácora global de actividad (solo admin).
 *  - Timbrado vía API de Facter con la llave en la variable de entorno
 *    FACTER_API_KEY (nunca en código). Sin llave o sin saldo, la factura
 *    queda en borrador y el botón explica por qué.
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const { db, registrarBitacora } = require('./db');
const { EMISOR, round2, calcularConcepto, calcularTotales, generarXml, generarJsonCfdi } = require('./xml');
const facter = require('./facter');

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const PORT = parseInt(process.env.PORT || '3000', 10);
const MOTIVOS_CANCELACION = { '01': 'Comprobantes emitidos con errores con relación', '02': 'Comprobantes emitidos con errores sin relación', '03': 'No se llevó a cabo la operación', '04': 'Operación nominativa relacionada en una factura global' };

// ---------- utilidades ----------
function nuevaSesion(usuarioId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sesiones (token, usuario_id) VALUES (?, ?)').run(token, usuarioId);
  return token;
}

function sesion(req) {
  const token = (req.body && req.body.token) || req.query.token || '';
  if (!token) return null;
  const row = db.prepare(
    `SELECT s.token, u.* FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token = ?`
  ).get(token);
  if (!row || row.activo !== 1) return null;
  return { token, usuario: row };
}

function requiereSesion(soloAdmin = false) {
  return (req, res, next) => {
    const s = sesion(req);
    if (!s) return res.status(401).json({ ok: false, error: 'Sesión inválida o expirada' });
    if (soloAdmin && s.usuario.rol !== 'admin') return res.status(403).json({ ok: false, error: 'Solo el administrador puede hacer esto' });
    req.sesion = s;
    next();
  };
}

const ok = (res, data) => res.json({ ok: true, ...data });
const falla = (res, error, status = 400) => res.status(status).json({ ok: false, error });

function usuarioPublico(u) {
  if (!u) return null;
  return { id: u.id, nombre: u.nombre, email: u.email, rol: u.rol, activo: u.activo === 1, creadoEn: u.creado_en };
}

function clientePublico(c) {
  if (!c) return null;
  return {
    id: c.id, razonSocial: c.razon_social, rfc: c.rfc, regimenFiscal: c.regimen_fiscal,
    codigoPostal: c.codigo_postal, email: c.email, activo: c.activo === 1, creadoEn: c.creado_en,
  };
}

function nombreUsuario(id) {
  if (!id) return '';
  const u = db.prepare('SELECT nombre, email FROM usuarios WHERE id = ?').get(id);
  return u ? (u.nombre || u.email) : '';
}

function facturaPublica(f) {
  const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(f.cliente_id);
  return {
    id: f.id, serie: f.serie, folio: f.folio, folioCompleto: `${f.serie} ${f.folio}`,
    clienteId: f.cliente_id, cliente: clientePublico(cliente),
    fecha: f.fecha, formaPago: f.forma_pago, metodoPago: f.metodo_pago, usoCfdi: f.uso_cfdi,
    moneda: f.moneda, tipo: f.tipo,
    subtotal: f.subtotal, iva: f.iva, retIva: f.ret_iva, retIsr: f.ret_isr, total: f.total,
    estatus: f.estatus, uuid: f.uuid, motivoCancelacion: f.motivo_cancelacion,
    creadoPor: nombreUsuario(f.creado_por), creadoPorId: f.creado_por, creadoEn: f.creado_en,
    timbradoPor: nombreUsuario(f.timbrado_por), timbradoEn: f.timbrado_en,
    canceladoPor: nombreUsuario(f.cancelado_por), canceladoEn: f.cancelado_en,
    actualizadoEn: f.actualizado_en,
  };
}

function conceptosDe(facturaId) {
  return db.prepare('SELECT * FROM conceptos WHERE factura_id = ? ORDER BY id').all(facturaId)
    .map((c) => calcularConcepto(c));
}

function guardarConceptos(facturaId, conceptos) {
  db.prepare('DELETE FROM conceptos WHERE factura_id = ?').run(facturaId);
  const ins = db.prepare(`INSERT INTO conceptos (factura_id, clave_prod_serv, clave_unidad, cantidad, descripcion, valor_unitario, importe)
                          VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const c of conceptos) ins.run(facturaId, c.claveProdServ, c.claveUnidad, c.cantidad, c.descripcion, c.valorUnitario, c.importe);
}

function validarConceptos(lista) {
  if (!Array.isArray(lista) || lista.length < 1 || lista.length > 100) return 'Agrega al menos un concepto';
  for (const c of lista) {
    if (!c.descripcion || !(Number(c.cantidad) > 0) || !(Number(c.valorUnitario ?? c.valor_unitario) >= 0)) {
      return 'Cada concepto necesita descripción, cantidad mayor a cero y valor unitario';
    }
  }
  return null;
}

// ---------- acceso: registro inicial, login, usuarios ----------
app.post('/api/estadoregistro', (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM usuarios').get().n;
  ok(res, { hayUsuarios: n > 0 });
});

app.post('/api/registroinicial', async (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM usuarios').get().n;
  if (n > 0) return falla(res, 'El registro inicial ya se cerró: pide tu cuenta al administrador');
  const { nombre = '', email, password } = req.body || {};
  if (!nombre || !email || !password || password.length < 6) return falla(res, 'Nombre, correo y contraseña (mín. 6) requeridos');
  const hash = await bcrypt.hash(password, 10);
  try {
    const info = db.prepare(`INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES (?, ?, ?, 'admin')`)
      .run(nombre, String(email).trim().toLowerCase(), hash);
    const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(info.lastInsertRowid);
    registrarBitacora(u, 'registro_inicial', 'usuario', u.id, 'Primera cuenta (administrador) creada desde la página');
    const token = nuevaSesion(u.id);
    ok(res, { token, usuario: usuarioPublico(u) });
  } catch {
    falla(res, 'Ese correo ya está registrado');
  }
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body || {};
  const u = db.prepare('SELECT * FROM usuarios WHERE email = ?').get(String(email || '').trim().toLowerCase());
  if (!u || u.activo !== 1 || !(await bcrypt.compare(password || '', u.password_hash))) {
    return falla(res, 'Correo o contraseña incorrectos', 401);
  }
  registrarBitacora(u, 'login', 'usuario', u.id, 'Inicio de sesión');
  const token = nuevaSesion(u.id);
  ok(res, { token, usuario: usuarioPublico(u) });
});

app.post('/api/logout', (req, res) => {
  const s = sesion(req);
  if (s) db.prepare('DELETE FROM sesiones WHERE token = ?').run(s.token);
  ok(res, {});
});

app.post('/api/me', requiereSesion(), (req, res) => {
  ok(res, { usuario: usuarioPublico(req.sesion.usuario) });
});

app.post('/api/usuarios', requiereSesion(true), (req, res) => {
  const rows = db.prepare('SELECT * FROM usuarios ORDER BY id').all();
  ok(res, { usuarios: rows.map(usuarioPublico) });
});

app.post('/api/crearusuario', requiereSesion(true), async (req, res) => {
  const { nombre = '', email, password, rol = 'facturista' } = req.body || {};
  if (!nombre || !email || !password || password.length < 6) return falla(res, 'Nombre, correo y contraseña (mín. 6) requeridos');
  if (!['admin', 'facturista'].includes(rol)) return falla(res, 'Rol inválido');
  const hash = await bcrypt.hash(password, 10);
  try {
    const info = db.prepare(`INSERT INTO usuarios (nombre, email, password_hash, rol, creado_por) VALUES (?, ?, ?, ?, ?)`)
      .run(nombre, String(email).trim().toLowerCase(), hash, rol, req.sesion.usuario.id);
    const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(info.lastInsertRowid);
    registrarBitacora(req.sesion.usuario, 'crear_usuario', 'usuario', u.id, `Cuenta creada para ${u.email} con rol ${rol}`);
    ok(res, { usuario: usuarioPublico(u) });
  } catch {
    falla(res, 'Ese correo ya está registrado');
  }
});

app.post('/api/usuarioactivo', requiereSesion(true), (req, res) => {
  const { id, activo } = req.body || {};
  const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(id || -1);
  if (!u) return falla(res, 'Usuario no encontrado', 404);
  if (u.id === req.sesion.usuario.id && !activo) return falla(res, 'No puedes desactivar tu propia cuenta');
  db.prepare('UPDATE usuarios SET activo = ? WHERE id = ?').run(activo ? 1 : 0, u.id);
  if (!activo) db.prepare('DELETE FROM sesiones WHERE usuario_id = ?').run(u.id);
  registrarBitacora(req.sesion.usuario, activo ? 'activar_usuario' : 'desactivar_usuario', 'usuario', u.id, `Cuenta de ${u.email} ${activo ? 'activada' : 'desactivada'}`);
  ok(res, { usuario: usuarioPublico(db.prepare('SELECT * FROM usuarios WHERE id = ?').get(u.id)) });
});

// ---------- clientes ----------
app.post('/api/clientes', requiereSesion(), (req, res) => {
  const rows = db.prepare('SELECT * FROM clientes ORDER BY razon_social').all();
  ok(res, { clientes: rows.map(clientePublico) });
});

app.post('/api/crearcliente', requiereSesion(), (req, res) => {
  const b = req.body || {};
  const razonSocial = String(b.razonSocial || '').trim();
  const rfc = String(b.rfc || '').trim().toUpperCase();
  if (!razonSocial || rfc.length < 12 || rfc.length > 13) return falla(res, 'Razón social y RFC válido (12 o 13 caracteres) requeridos');
  try {
    const info = db.prepare(`INSERT INTO clientes (razon_social, rfc, regimen_fiscal, codigo_postal, email, creado_por)
                             VALUES (?, ?, ?, ?, ?, ?)`)
      .run(razonSocial, rfc, String(b.regimenFiscal || ''), String(b.codigoPostal || ''), String(b.email || ''), req.sesion.usuario.id);
    const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(info.lastInsertRowid);
    registrarBitacora(req.sesion.usuario, 'crear_cliente', 'cliente', c.id, `${c.razon_social} (${c.rfc})`);
    ok(res, { cliente: clientePublico(c) });
  } catch {
    falla(res, 'Ese RFC ya está en el catálogo');
  }
});

app.post('/api/editarcliente', requiereSesion(), (req, res) => {
  const b = req.body || {};
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(b.id || -1);
  if (!c) return falla(res, 'Cliente no encontrado', 404);
  const razonSocial = String(b.razonSocial ?? c.razon_social).trim();
  if (!razonSocial) return falla(res, 'La razón social es requerida');
  db.prepare(`UPDATE clientes SET razon_social = ?, regimen_fiscal = ?, codigo_postal = ?, email = ? WHERE id = ?`)
    .run(razonSocial, String(b.regimenFiscal ?? c.regimen_fiscal), String(b.codigoPostal ?? c.codigo_postal), String(b.email ?? c.email), c.id);
  registrarBitacora(req.sesion.usuario, 'editar_cliente', 'cliente', c.id, `${razonSocial} (${c.rfc})`);
  ok(res, { cliente: clientePublico(db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.id)) });
});

// ---------- facturas ----------
app.post('/api/facturas', requiereSesion(), (req, res) => {
  const { estatus } = req.body || {};
  const rows = estatus
    ? db.prepare('SELECT * FROM facturas WHERE estatus = ? ORDER BY id DESC').all(estatus)
    : db.prepare('SELECT * FROM facturas ORDER BY id DESC').all();
  ok(res, { facturas: rows.map(facturaPublica) });
});

app.post('/api/crearfactura', requiereSesion(), (req, res) => {
  const b = req.body || {};
  const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(b.clienteId || -1);
  if (!cliente) return falla(res, 'Selecciona un cliente del catálogo');
  const errorConceptos = validarConceptos(b.conceptos);
  if (errorConceptos) return falla(res, errorConceptos);
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') ? b.fecha : new Date().toISOString().slice(0, 10);
  const metodoPago = ['PUE', 'PPD'].includes(b.metodoPago) ? b.metodoPago : 'PUE';
  const conceptos = b.conceptos.map(calcularConcepto);
  const t = calcularTotales(conceptos);
  const serie = 'A';
  const folio = (db.prepare('SELECT COALESCE(MAX(folio), 0) AS m FROM facturas WHERE serie = ?').get(serie).m) + 1;
  const info = db.prepare(`INSERT INTO facturas
    (serie, folio, cliente_id, fecha, forma_pago, metodo_pago, uso_cfdi, moneda,
     subtotal, iva, ret_iva, ret_isr, total, creado_por, idempotency_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'MXN', ?, ?, ?, ?, ?, ?, ?)`)
    .run(serie, folio, cliente.id, fecha, String(b.formaPago || '03'), metodoPago, String(b.usoCfdi || 'G03'),
      t.subtotal, t.iva, t.retIva, t.retIsr, t.total, req.sesion.usuario.id, crypto.randomUUID());
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(info.lastInsertRowid);
  guardarConceptos(f.id, conceptos);
  registrarBitacora(req.sesion.usuario, 'crear', 'factura', f.id,
    `Factura ${f.serie} ${f.folio} creada para ${cliente.razon_social} por $${fmtNum(f.total)} MXN`);
  ok(res, { factura: facturaPublica(db.prepare('SELECT * FROM facturas WHERE id = ?').get(f.id)) });
});

function fmtNum(n) {
  return Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

app.post('/api/factura', requiereSesion(), (req, res) => {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get((req.body || {}).id || -1);
  if (!f) return falla(res, 'Factura no encontrada', 404);
  const conceptos = conceptosDe(f.id);
  const complementos = db.prepare('SELECT * FROM complementos WHERE factura_id = ? ORDER BY id').all(f.id)
    .map((c) => ({
      id: c.id, tipo: c.tipo, fecha: c.fecha, monto: c.monto,
      datos: JSON.parse(c.datos || '{}'), creadoPor: nombreUsuario(c.creado_por), creadoEn: c.creado_en,
    }));
  const historial = db.prepare(`SELECT * FROM bitacora WHERE entidad = 'factura' AND entidad_id = ? ORDER BY id`).all(f.id)
    .map((r) => ({ id: r.id, usuario: r.usuario_nombre, accion: r.accion, detalle: r.detalle, creadoEn: r.creado_en }));
  ok(res, {
    factura: facturaPublica(f),
    conceptos: conceptos.map((c) => ({
      claveProdServ: c.claveProdServ, claveUnidad: c.claveUnidad, cantidad: c.cantidad,
      descripcion: c.descripcion, valorUnitario: c.valorUnitario, importe: c.importe,
      iva: c.iva, retIva: c.retIva, retIsr: c.retIsr,
    })),
    complementos, historial,
  });
});

app.post('/api/editarfactura', requiereSesion(), (req, res) => {
  const b = req.body || {};
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(b.id || -1);
  if (!f) return falla(res, 'Factura no encontrada', 404);
  if (f.estatus !== 'borrador') return falla(res, 'Solo se puede editar una factura en borrador');
  const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(b.clienteId || f.cliente_id);
  if (!cliente) return falla(res, 'Cliente inválido');
  const errorConceptos = validarConceptos(b.conceptos);
  if (errorConceptos) return falla(res, errorConceptos);
  const conceptos = b.conceptos.map(calcularConcepto);
  const t = calcularTotales(conceptos);
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') ? b.fecha : f.fecha;
  const metodoPago = ['PUE', 'PPD'].includes(b.metodoPago) ? b.metodoPago : f.metodo_pago;
  db.prepare(`UPDATE facturas SET cliente_id = ?, fecha = ?, forma_pago = ?, metodo_pago = ?, uso_cfdi = ?,
              subtotal = ?, iva = ?, ret_iva = ?, ret_isr = ?, total = ?, actualizado_en = datetime('now') WHERE id = ?`)
    .run(cliente.id, fecha, String(b.formaPago || f.forma_pago), metodoPago, String(b.usoCfdi || f.uso_cfdi),
      t.subtotal, t.iva, t.retIva, t.retIsr, t.total, f.id);
  guardarConceptos(f.id, conceptos);
  registrarBitacora(req.sesion.usuario, 'editar', 'factura', f.id,
    `Factura ${f.serie} ${f.folio} editada; total $${fmtNum(t.total)} MXN`);
  ok(res, { factura: facturaPublica(db.prepare('SELECT * FROM facturas WHERE id = ?').get(f.id)) });
});

// Descarga del XML CFDI 4.0 (el timbrado si ya existe; si no, el generado).
app.get('/api/facturas/:id/xml', (req, res) => {
  const s = sesion(req);
  if (!s) return res.status(401).send('Sesión inválida');
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(req.params.id);
  if (!f) return res.status(404).send('Factura no encontrada');
  let xml;
  if (f.xml_timbrado) {
    xml = f.xml_timbrado;
  } else {
    const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(f.cliente_id);
    const cp = db.prepare(`SELECT * FROM complementos WHERE factura_id = ? AND tipo = 'carta_porte' ORDER BY id LIMIT 1`).get(f.id);
    xml = generarXml(f, cliente, conceptosDe(f.id), cp ? JSON.parse(cp.datos || '{}') : null);
  }
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="factura-${f.serie}${f.folio}.xml"`);
  res.send(xml);
});

// ---------- timbrado con Facter ----------
app.post('/api/timbrar', requiereSesion(), async (req, res) => {
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get((req.body || {}).id || -1);
  if (!f) return falla(res, 'Factura no encontrada', 404);
  if (f.estatus === 'timbrada') return falla(res, 'Esta factura ya está timbrada');
  if (f.estatus === 'cancelada') return falla(res, 'Una factura cancelada no se puede timbrar');
  const yo = req.sesion.usuario;

  if (!facter.hayLlave()) {
    registrarBitacora(yo, 'timbrar_sin_llave', 'factura', f.id, 'Intento de timbrado sin FACTER_API_KEY configurada');
    return falla(res, 'Timbrado no disponible: falta configurar la llave de la API de Facter en el servidor (variable FACTER_API_KEY). La factura queda en borrador.');
  }
  const saldo = await facter.saldoTimbres();
  if (saldo.error) return falla(res, `No se pudo verificar el saldo de timbres: ${saldo.error}. La factura queda en borrador.`, 502);
  if (saldo.saldo !== null && saldo.saldo <= 0) {
    registrarBitacora(yo, 'timbrar_sin_saldo', 'factura', f.id, 'Intento de timbrado con saldo de timbres en 0');
    return falla(res, 'Saldo de timbres de la API en 0: compra un paquete de timbres en Facter (mínimo 25) para poder timbrar. La factura queda en borrador.');
  }

  const cliente = db.prepare('SELECT * FROM clientes WHERE id = ?').get(f.cliente_id);
  const cfdiJson = generarJsonCfdi(f, cliente, conceptosDe(f.id));
  const r = await facter.timbrarCfdi(cfdiJson, f.idempotency_key || crypto.randomUUID());
  if (!r.ok) {
    registrarBitacora(yo, 'timbrar_error', 'factura', f.id, `Facter rechazó el timbrado: ${r.error}`);
    return falla(res, `Facter no timbró la factura: ${r.error}. La factura queda en borrador.`, 502);
  }
  db.prepare(`UPDATE facturas SET estatus = 'timbrada', uuid = ?, xml_timbrado = ?,
              timbrado_por = ?, timbrado_en = datetime('now'), actualizado_en = datetime('now') WHERE id = ?`)
    .run(r.uuid, r.xml, yo.id, f.id);
  registrarBitacora(yo, 'timbrar', 'factura', f.id, `Factura ${f.serie} ${f.folio} timbrada. UUID ${r.uuid}`);
  ok(res, { factura: facturaPublica(db.prepare('SELECT * FROM facturas WHERE id = ?').get(f.id)) });
});

app.post('/api/cancelar', requiereSesion(), (req, res) => {
  const { id, motivo } = req.body || {};
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(id || -1);
  if (!f) return falla(res, 'Factura no encontrada', 404);
  if (f.estatus === 'cancelada') return falla(res, 'Esta factura ya está cancelada');
  if (!MOTIVOS_CANCELACION[motivo]) return falla(res, 'Motivo de cancelación SAT inválido (01, 02, 03 o 04)');
  const yo = req.sesion.usuario;
  db.prepare(`UPDATE facturas SET estatus = 'cancelada', motivo_cancelacion = ?,
              cancelado_por = ?, cancelado_en = datetime('now'), actualizado_en = datetime('now') WHERE id = ?`)
    .run(motivo, yo.id, f.id);
  registrarBitacora(yo, 'cancelar', 'factura', f.id,
    `Factura ${f.serie} ${f.folio} cancelada. Motivo ${motivo}: ${MOTIVOS_CANCELACION[motivo]}`);
  ok(res, { factura: facturaPublica(db.prepare('SELECT * FROM facturas WHERE id = ?').get(f.id)) });
});

// ---------- complementos ----------
app.post('/api/crearcomplemento', requiereSesion(), (req, res) => {
  const b = req.body || {};
  const f = db.prepare('SELECT * FROM facturas WHERE id = ?').get(b.facturaId || -1);
  if (!f) return falla(res, 'Factura no encontrada', 404);
  if (!['carta_porte', 'nota_credito', 'complemento_pago'].includes(b.tipo)) return falla(res, 'Tipo de complemento inválido');
  if (b.tipo === 'carta_porte' && f.estatus !== 'borrador') return falla(res, 'La Carta Porte se captura mientras la factura está en borrador');
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '') ? b.fecha : new Date().toISOString().slice(0, 10);
  const info = db.prepare(`INSERT INTO complementos (factura_id, tipo, fecha, monto, datos, creado_por)
                           VALUES (?, ?, ?, ?, ?, ?)`)
    .run(f.id, b.tipo, fecha, Number(b.monto) || 0, JSON.stringify(b.datos || {}), req.sesion.usuario.id);
  const nombres = { carta_porte: 'Carta Porte 3.1', nota_credito: 'Nota de crédito', complemento_pago: 'Complemento de pago' };
  registrarBitacora(req.sesion.usuario, 'crear_complemento', 'factura', f.id,
    `${nombres[b.tipo]} registrada en la factura ${f.serie} ${f.folio}${b.tipo !== 'carta_porte' ? ` por $${fmtNum(Number(b.monto) || 0)} MXN` : ''}`);
  ok(res, { complementoId: info.lastInsertRowid });
});

// ---------- bitácora global (solo admin) ----------
app.post('/api/bitacora', requiereSesion(true), (req, res) => {
  const rows = db.prepare('SELECT * FROM bitacora ORDER BY id DESC LIMIT 500').all();
  ok(res, {
    bitacora: rows.map((r) => ({
      id: r.id, usuario: r.usuario_nombre, accion: r.accion, entidad: r.entidad,
      entidadId: r.entidad_id, detalle: r.detalle, creadoEn: r.creado_en,
    })),
  });
});

// ---------- configuración ----------
app.post('/api/configuracion', requiereSesion(), async (req, res) => {
  const saldo = await facter.saldoTimbres();
  ok(res, {
    emisor: {
      razonSocial: EMISOR.nombre, rfc: EMISOR.rfc, regimenFiscal: EMISOR.regimenFiscal,
      codigoPostal: EMISOR.codigoPostal, certificado: EMISOR.certificado,
    },
    facter: saldo,
    motivosCancelacion: MOTIVOS_CANCELACION,
  });
});

// SPA: cualquier ruta no-API devuelve la app.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Portal de Facturas Lavluj escuchando en http://localhost:${PORT}`);
});
