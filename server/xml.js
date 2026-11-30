'use strict';
/**
 * Cálculos y generación del XML CFDI 4.0 del Portal de Facturas Lavluj.
 *
 * Reglas de totales (las mismas de la página «Facturas CFDI — Lavluj»):
 *   subtotal = Σ importes de conceptos
 *   IVA trasladado 16% · Retención IVA 4% · Retención ISR 1.25%
 *   total = subtotal + IVA − Ret. IVA − Ret. ISR
 * Los impuestos se calculan por concepto (redondeo a 2 decimales) y se suman,
 * para que el XML cuadre concepto por concepto.
 */

const EMISOR = {
  rfc: 'LLO120621HK6',
  nombre: 'LAVLUJ LOGISTICS',
  regimenFiscal: '624',
  codigoPostal: '84094',
  certificado: '00001000000729502025',
};

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const fmt = (n) => round2(n).toFixed(2);

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** Normaliza y calcula un concepto: importe e impuestos por concepto. */
function calcularConcepto(c) {
  const cantidad = Number(c.cantidad) || 0;
  const valorUnitario = Number(c.valorUnitario ?? c.valor_unitario) || 0;
  const importe = round2(cantidad * valorUnitario);
  return {
    claveProdServ: String(c.claveProdServ ?? c.clave_prod_serv ?? '78101800'),
    claveUnidad: String(c.claveUnidad ?? c.clave_unidad ?? 'E48'),
    cantidad,
    descripcion: String(c.descripcion || ''),
    valorUnitario,
    importe,
    iva: round2(importe * 0.16),
    retIva: round2(importe * 0.04),
    retIsr: round2(importe * 0.0125),
  };
}

/** Totales de la factura a partir de sus conceptos ya calculados. */
function calcularTotales(conceptos) {
  const subtotal = round2(conceptos.reduce((s, c) => s + c.importe, 0));
  const iva = round2(conceptos.reduce((s, c) => s + c.iva, 0));
  const retIva = round2(conceptos.reduce((s, c) => s + c.retIva, 0));
  const retIsr = round2(conceptos.reduce((s, c) => s + c.retIsr, 0));
  const total = round2(subtotal + iva - retIva - retIsr);
  return { subtotal, iva, retIva, retIsr, total };
}

/**
 * Genera el XML CFDI 4.0 (sin timbre fiscal digital: el sello/UUID los pone
 * Facter al timbrar; ese XML timbrado se guarda en la factura).
 * `cartaPorte` (opcional): objeto con los datos capturados del complemento.
 */
function generarXml(factura, cliente, conceptos, cartaPorte) {
  const t = calcularTotales(conceptos);
  const fechaHora = `${factura.fecha}T12:00:00`;
  const lineas = [];
  lineas.push('<?xml version="1.0" encoding="UTF-8"?>');
  lineas.push(
    `<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"` +
    (cartaPorte ? ' xmlns:cartaporte31="http://www.sat.gob.mx/CartaPorte31"' : '') +
    ` xsi:schemaLocation="http://www.sat.gob.mx/cfd/4 http://www.sat.gob.mx/sitio_internet/cfd/4/cfdv40.xsd"` +
    ` Version="4.0" Serie="${esc(factura.serie)}" Folio="${esc(factura.folio)}" Fecha="${fechaHora}"` +
    ` FormaPago="${esc(factura.forma_pago)}" MetodoPago="${esc(factura.metodo_pago)}" Moneda="${esc(factura.moneda)}"` +
    ` TipoDeComprobante="${esc(factura.tipo || 'I')}" Exportacion="01" LugarExpedicion="${EMISOR.codigoPostal}"` +
    ` SubTotal="${fmt(t.subtotal)}" Total="${fmt(t.total)}">`
  );
  lineas.push(`  <cfdi:Emisor Rfc="${EMISOR.rfc}" Nombre="${EMISOR.nombre}" RegimenFiscal="${EMISOR.regimenFiscal}"/>`);
  lineas.push(
    `  <cfdi:Receptor Rfc="${esc(cliente.rfc)}" Nombre="${esc(cliente.razon_social)}"` +
    ` DomicilioFiscalReceptor="${esc(cliente.codigo_postal || '')}" RegimenFiscalReceptor="${esc(cliente.regimen_fiscal || '')}"` +
    ` UsoCFDI="${esc(factura.uso_cfdi)}"/>`
  );
  lineas.push('  <cfdi:Conceptos>');
  for (const c of conceptos) {
    lineas.push(
      `    <cfdi:Concepto ClaveProdServ="${esc(c.claveProdServ)}" Cantidad="${c.cantidad}" ClaveUnidad="${esc(c.claveUnidad)}"` +
      ` Descripcion="${esc(c.descripcion)}" ValorUnitario="${fmt(c.valorUnitario)}" Importe="${fmt(c.importe)}" ObjetoImp="02">`
    );
    lineas.push('      <cfdi:Impuestos>');
    lineas.push('        <cfdi:Traslados>');
    lineas.push(`          <cfdi:Traslado Base="${fmt(c.importe)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${fmt(c.iva)}"/>`);
    lineas.push('        </cfdi:Traslados>');
    lineas.push('        <cfdi:Retenciones>');
    lineas.push(`          <cfdi:Retencion Base="${fmt(c.importe)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.040000" Importe="${fmt(c.retIva)}"/>`);
    lineas.push(`          <cfdi:Retencion Base="${fmt(c.importe)}" Impuesto="001" TipoFactor="Tasa" TasaOCuota="0.012500" Importe="${fmt(c.retIsr)}"/>`);
    lineas.push('        </cfdi:Retenciones>');
    lineas.push('      </cfdi:Impuestos>');
    lineas.push('    </cfdi:Concepto>');
  }
  lineas.push('  </cfdi:Conceptos>');
  lineas.push(`  <cfdi:Impuestos TotalImpuestosRetenidos="${fmt(t.retIva + t.retIsr)}" TotalImpuestosTrasladados="${fmt(t.iva)}">`);
  lineas.push('    <cfdi:Retenciones>');
  lineas.push(`      <cfdi:Retencion Impuesto="002" Importe="${fmt(t.retIva)}"/>`);
  lineas.push(`      <cfdi:Retencion Impuesto="001" Importe="${fmt(t.retIsr)}"/>`);
  lineas.push('    </cfdi:Retenciones>');
  lineas.push('    <cfdi:Traslados>');
  lineas.push(`      <cfdi:Traslado Base="${fmt(t.subtotal)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${fmt(t.iva)}"/>`);
  lineas.push('    </cfdi:Traslados>');
  lineas.push('  </cfdi:Impuestos>');
  if (cartaPorte) {
    lineas.push('  <cfdi:Complemento>');
    lineas.push(cartaPorteXml(cartaPorte));
    lineas.push('  </cfdi:Complemento>');
  }
  lineas.push('</cfdi:Comprobante>');
  return lineas.join('\n');
}

/** Complemento Carta Porte 3.1 básico desde los datos capturados. */
function cartaPorteXml(d) {
  const ub = (d.ubicaciones || []).map((u) => {
    const tipo = u.tipo === 'Destino' ? 'Destino' : 'Origen';
    const id = tipo === 'Origen' ? 'OR000001' : 'DE000001';
    return `      <cartaporte31:Ubicacion TipoUbicacion="${tipo}" IDUbicacion="${id}" RFCRemitenteDestinatario="${esc(u.rfc || '')}" FechaHoraSalidaLlegada="${esc(u.fechaHora || '')}">` +
      `<cartaporte31:Domicilio Estado="${esc(u.estado || '')}" Pais="MEX" CodigoPostal="${esc(u.codigoPostal || '')}"/></cartaporte31:Ubicacion>`;
  }).join('\n');
  const merc = (d.mercanciasLista || []).map((m) =>
    `        <cartaporte31:Mercancia BienesTransp="${esc(m.bienesTransp || '78101800')}" Descripcion="${esc(m.descripcion || '')}" Cantidad="${Number(m.cantidad) || 1}" ClaveUnidad="${esc(m.claveUnidad || 'E48')}" PesoEnKg="${Number(m.pesoKg) || 0}"/>`
  ).join('\n');
  const t = d.transporte || {};
  return [
    '    <cartaporte31:CartaPorte Version="3.1" TranspInternac="No" TotalDistRec="' + (Number(d.totalDistRec) || 0) + '">',
    '      <cartaporte31:Ubicaciones>',
    ub,
    '      </cartaporte31:Ubicaciones>',
    '      <cartaporte31:Mercancias PesoBrutoTotal="' + (Number(d.pesoBrutoTotal) || 0) + '" UnidadPeso="KGM" NumTotalMercancias="' + ((d.mercanciasLista || []).length || 1) + '">',
    merc,
    '        <cartaporte31:Autotransporte PermSCT="' + esc(t.permSCT || 'TPAF01') + '" NumPermisoSCT="' + esc(t.numPermisoSCT || '') + '">',
    '          <cartaporte31:IdentificacionVehicular ConfigVehicular="' + esc(t.configVehicular || 'C2') + '" PlacaVM="' + esc(t.placaVM || '') + '" AnioModeloVM="' + esc(t.anioModelo || '') + '"/>',
    '          <cartaporte31:Seguros AseguraRespCivil="' + esc(t.aseguradora || '') + '" PolizaRespCivil="' + esc(t.poliza || '') + '"/>',
    '        </cartaporte31:Autotransporte>',
    '      </cartaporte31:Mercancias>',
    '      <cartaporte31:FiguraTransporte>',
    '        <cartaporte31:TiposFigura TipoFigura="01" RFCFigura="' + esc((d.operador || {}).rfc || '') + '" NumLicencia="' + esc((d.operador || {}).licencia || '') + '" NombreFigura="' + esc((d.operador || {}).nombre || '') + '"/>',
    '      </cartaporte31:FiguraTransporte>',
    '    </cartaporte31:CartaPorte>',
  ].join('\n');
}

/** CFDI en JSON para la API de Facter (POST /cfdis), espejo del XML. */
function generarJsonCfdi(factura, cliente, conceptos) {
  const t = calcularTotales(conceptos);
  return {
    version: '4.0',
    serie: factura.serie,
    folio: String(factura.folio),
    fecha: `${factura.fecha}T12:00:00`,
    forma_pago: factura.forma_pago,
    metodo_pago: factura.metodo_pago,
    moneda: factura.moneda,
    tipo_comprobante: factura.tipo || 'I',
    exportacion: '01',
    lugar_expedicion: EMISOR.codigoPostal,
    subtotal: round2(t.subtotal),
    total: round2(t.total),
    emisor: { rfc: EMISOR.rfc, nombre: EMISOR.nombre, regimen_fiscal: EMISOR.regimenFiscal },
    receptor: {
      rfc: cliente.rfc, nombre: cliente.razon_social,
      domicilio_fiscal: cliente.codigo_postal || '', regimen_fiscal: cliente.regimen_fiscal || '',
      uso_cfdi: factura.uso_cfdi,
    },
    conceptos: conceptos.map((c) => ({
      clave_prod_serv: c.claveProdServ, clave_unidad: c.claveUnidad, cantidad: c.cantidad,
      descripcion: c.descripcion, valor_unitario: round2(c.valorUnitario), importe: round2(c.importe),
      objeto_imp: '02',
      impuestos: {
        traslados: [{ base: round2(c.importe), impuesto: '002', tipo_factor: 'Tasa', tasa_o_cuota: '0.160000', importe: round2(c.iva) }],
        retenciones: [
          { base: round2(c.importe), impuesto: '002', tipo_factor: 'Tasa', tasa_o_cuota: '0.040000', importe: round2(c.retIva) },
          { base: round2(c.importe), impuesto: '001', tipo_factor: 'Tasa', tasa_o_cuota: '0.012500', importe: round2(c.retIsr) },
        ],
      },
    })),
    impuestos: {
      total_impuestos_trasladados: round2(t.iva),
      total_impuestos_retenidos: round2(t.retIva + t.retIsr),
      traslados: [{ base: round2(t.subtotal), impuesto: '002', tipo_factor: 'Tasa', tasa_o_cuota: '0.160000', importe: round2(t.iva) }],
      retenciones: [
        { impuesto: '002', importe: round2(t.retIva) },
        { impuesto: '001', importe: round2(t.retIsr) },
      ],
    },
  };
}

module.exports = { EMISOR, round2, fmt, esc, calcularConcepto, calcularTotales, generarXml, generarJsonCfdi };
