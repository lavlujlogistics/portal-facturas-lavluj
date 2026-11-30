'use strict';
/**
 * Cliente de la API de timbrado de Facter (v2.facter.com.mx).
 *
 * La llave se lee SOLO de la variable de entorno FACTER_API_KEY del servidor.
 * NUNCA se escribe en código, en el repo ni en la base de datos.
 *
 * Operaciones (ver ~/workspace/custom-connectors/custom.facter/CONNECTOR.md):
 *   GET  /timbres  → saldo de timbres de la bolsa de la API
 *   POST /cfdis    → timbrar un CFDI (encabezado Idempotency-Key obligatorio)
 *
 * Base de producción: https://v2.facter.com.mx/api/ext/v1
 * (FACTER_BASE_URL permite apuntar a demo en pruebas controladas.)
 */

const BASE = (process.env.FACTER_BASE_URL || 'https://v2.facter.com.mx/api/ext/v1').replace(/\/$/, '');

function hayLlave() {
  return Boolean(process.env.FACTER_API_KEY);
}

async function llamar(metodo, ruta, { cuerpo, idempotencyKey } = {}) {
  const headers = {
    'Authorization': `Bearer ${process.env.FACTER_API_KEY}`,
    'Accept': 'application/json',
  };
  if (cuerpo) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const resp = await fetch(`${BASE}${ruta}`, {
    method: metodo,
    headers,
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    redirect: 'manual',
  });
  const texto = await resp.text();
  let datos = null;
  try { datos = JSON.parse(texto); } catch { /* respuesta no JSON */ }
  return { status: resp.status, datos, texto };
}

/** Saldo de timbres de la API. Sin llave → { configurado: false }. */
async function saldoTimbres() {
  if (!hayLlave()) return { configurado: false, saldo: null };
  try {
    const r = await llamar('GET', '/timbres');
    if (r.status !== 200) return { configurado: true, saldo: null, error: `Facter respondió ${r.status}` };
    const d = (r.datos && (r.datos.data || r.datos)) || {};
    return { configurado: true, saldo: typeof d.saldo === 'number' ? d.saldo : null, consumidosMes: d.consumidos_mes_actual ?? null };
  } catch (e) {
    return { configurado: true, saldo: null, error: `No se pudo consultar el saldo: ${e.message}` };
  }
}

/**
 * Timbra un CFDI. Devuelve { ok, uuid, xml, error, status }.
 * El llamador decide el mensaje al usuario; aquí no se guarda nada.
 */
async function timbrarCfdi(cfdiJson, idempotencyKey) {
  try {
    const r = await llamar('POST', '/cfdis', { cuerpo: cfdiJson, idempotencyKey });
    const d = (r.datos && (r.datos.data || r.datos)) || {};
    const uuid = d.uuid || d.UUID || (d.timbre && (d.timbre.uuid || d.timbre.UUID)) || '';
    const xml = d.xml || d.cfdi_xml || (d.timbre && d.timbre.xml) || '';
    if (r.status >= 200 && r.status < 300 && uuid) {
      return { ok: true, uuid: String(uuid).toUpperCase(), xml: String(xml || ''), status: r.status };
    }
    const msg = (r.datos && (r.datos.message || r.datos.error)) ||
      (r.status >= 200 && r.status < 300 ? 'Facter no devolvió el UUID del timbre' : `Facter respondió ${r.status}`);
    return { ok: false, uuid: '', xml: '', error: String(msg).slice(0, 500), status: r.status };
  } catch (e) {
    return { ok: false, uuid: '', xml: '', error: `Error de red al timbrar: ${e.message}`, status: 0 };
  }
}

module.exports = { hayLlave, saldoTimbres, timbrarCfdi };
