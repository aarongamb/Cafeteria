/* app.js — Pantallas del administrador:
   Inventario, Entrada al almacén, Salida a cafetería y Más (dependientes, ajustes, registro y copia de seguridad).
   Todo queda detrás de la contraseña (ver seguridad.js). */

const CATEGORIAS = ['Bebidas', 'Comestibles', 'Cigarros y tabacos', 'Higiene', 'Cocina', 'Otros'];
const TIPOS = ['Unidad', 'Caja', 'Lote'];
const MENU = [['inventario', 'Inventario'], ['entrada', 'Entrada'], ['salida', 'Salida'], ['mas', 'Más']];
const DIAS_AVISO_COPIA = 7;

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = t => String(t == null ? '' : t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
const din = c => (c / 100).toFixed(2);
/* precio por unidad: hasta 3 decimales (ej: 1.25, 8.333) para no esconder fracciones */
const dinU = c => { const s = (c / 100).toFixed(3); return s.endsWith('0') ? s.slice(0, -1) : s; };
const aCentavos = t => /^\d+([.,]\d{1,2})?$/.test(String(t).trim()) ? Math.round(parseFloat(String(t).trim().replace(',', '.')) * 100) : null;
const aEntero = t => /^\d+$/.test(String(t).trim()) && Number(t) > 0 ? Number(t) : null;
const aEnteroCero = t => /^\d+$/.test(String(t).trim()) ? Number(t) : null;
const fechaCorta = t => new Date(t).toLocaleDateString('es');
const fechaHora = t => new Date(t).toLocaleString('es');

const estado = {
  productos: [], lotes: [], pendientes: [], dependientes: [], establecimiento: 'Cafetería', desbloqueada: false, verElim: false, version: 0, ultimaCopia: null,
  pestana: 'inventario', sub: '', busqueda: '', categoria: 'Todas', filtroReg: '', limiteReg: 100
};

function nombreTipo(tipo, plural) {
  const m = { Unidad: ['unidad', 'unidades'], Caja: ['caja', 'cajas'], Lote: ['lote', 'lotes'] }[tipo];
  return plural ? m[1] : m[0];
}

/* Unidades por caja/lote que ya conocemos de ese producto (para rellenar el campo). */
function unidadesConocidas(p, tipo) {
  if (!p || tipo === 'Unidad') return '';
  const pr = p.presentaciones.find(x => x.nombre === tipo);
  if (pr && pr.unidades > 1) return String(pr.unidades);
  const l = estado.lotes
    .filter(x => x.productoId === p.id && x.presentacion === tipo)
    .sort((a, b) => b.fecha - a.fecha)[0];
  if (l) {
    const u = l.unidadesPor || (l.cantidad ? l.unidades / l.cantidad : 0);
    if (u > 1) return String(u);
  }
  return '';
}

/* Costo (en centavos) de sacar `unidades` del almacén según los lotes, más viejo primero.
   Devuelve null si no alcanza. */
function costoFIFO(productoId, unidades) {
  const ls = estado.lotes.filter(l => l.productoId === productoId && l.almacen > 0).sort((a, b) => a.fecha - b.fecha);
  let faltan = unidades;
  let total = 0;
  for (const l of ls) {
    if (faltan <= 0) break;
    const toma = Math.min(l.almacen, faltan);
    total += toma * (l.costoTotal / l.unidades);
    faltan -= toma;
  }
  return faltan > 0 ? null : total;
}

/* Costo por unidad (en centavos) de la última compra del producto. */
function costoUltimaCompra(productoId) {
  const l = estado.lotes
    .filter(x => x.productoId === productoId && x.presentacion !== 'Ajuste')
    .sort((a, b) => b.fecha - a.fecha)[0];
  return l ? l.costoTotal / l.unidades : null;
}

const esPoco = (p, st) => p.stockMinimo > 0 && (st[p.id] ? st[p.id].almacen : 0) <= p.stockMinimo;

/* ---------- utilidades de pantalla ---------- */

let _temporizador;
function aviso(texto, error = false) {
  const a = $('#aviso');
  a.textContent = texto;
  a.className = 'visible' + (error ? ' error' : '');
  clearTimeout(_temporizador);
  _temporizador = setTimeout(() => { a.className = ''; }, error ? 4500 : 2200);
}

function abrirPanel(html) {
  const p = $('#panel');
  p.innerHTML = `<div class="hoja">${html}</div>`;
  p.classList.add('abierto');
  p.scrollTop = 0;
  document.body.style.overflow = 'hidden';
}
function cerrarPanel() {
  const p = $('#panel');
  p.classList.remove('abierto');
  p.innerHTML = '';
  document.body.style.overflow = '';
}

function mapaStock() {
  const m = {};
  for (const l of estado.lotes) {
    const s = m[l.productoId] || (m[l.productoId] = { almacen: 0, cafeteria: 0 });
    s.almacen += l.almacen;
    s.cafeteria += l.cafeteria;
  }
  return m;
}

async function recargar() {
  const [productos, lotes, pendientes, dependientes, version, ultimaCopia, establecimiento] = await Promise.all([
    DB.listarProductos(), DB.listarLotes(), DB.listarPendientes(), DB.listarDependientes(),
    DB.leerConfig('versionCatalogo', 0), DB.leerConfig('ultimaCopia', null), DB.leerConfig('establecimiento', 'Cafetería')
  ]);
  Object.assign(estado, { productos, lotes, pendientes, dependientes, version, ultimaCopia, establecimiento });
  pintar();
}

function pintarTitulo() {
  $('#titulo').textContent = '☕ ' + estado.establecimiento;
  document.title = estado.establecimiento;
}

function pintar() {
  if (!estado.desbloqueada) return;
  pintarTitulo();
  pintarBanner();
  pintarMenu();
  if (estado.pestana === 'inventario') vistaInventario();
  else if (estado.pestana === 'entrada') vistaEntrada();
  else if (estado.pestana === 'salida') vistaSalida();
  else vistaMas();
}

function pintarMenu() {
  $('#menu').innerHTML = MENU.map(([p, t]) => `<button data-p="${p}" class="${p === estado.pestana ? 'activa' : ''}">${t}</button>`).join('');
  $$('#menu button').forEach(b => {
    b.onclick = () => { estado.pestana = b.dataset.p; estado.sub = ''; pintar(); window.scrollTo(0, 0); };
  });
}

function pintarBanner() {
  const n = estado.pendientes.length;
  const b = $('#banner');
  b.hidden = n === 0;
  b.textContent = `⚠ ${n} cambio${n === 1 ? '' : 's'} sin sincronizar con los dependientes · versión ${estado.version}`;
}

function verPendientes() {
  const items = [...estado.pendientes].sort((a, b) => b.fecha - a.fecha);
  abrirPanel(`
    <h2>Cambios sin sincronizar</h2>
    <p class="nota">Versión actual del catálogo: ${estado.version}. Estos cambios todavía no están en la tablet de los dependientes. (El botón para generar el archivo llega más adelante.)</p>
    <ul class="lista-simple">${items.map(i => `<li>${esc(i.texto)}<small>${esc(fechaHora(i.fecha))}</small></li>`).join('')}</ul>
    <div class="acciones"><button class="sec" id="p-cerrar">Cerrar</button></div>`);
  $('#p-cerrar').onclick = cerrarPanel;
}

/* ---------- inventario ---------- */

function vistaInventario() {
  const st = mapaStock();
  const activos = estado.productos.filter(p => p.activo !== false);
  const totalAlm = activos.reduce((s, p) => s + (st[p.id] ? st[p.id].almacen : 0), 0);
  const bajos = activos.filter(p => esPoco(p, st));
  if (estado.categoria === 'Poco stock' && !bajos.length) estado.categoria = 'Todas';

  const dias = estado.ultimaCopia ? Math.floor((Date.now() - estado.ultimaCopia) / 86400000) : null;
  const avisoCopia = activos.length && (dias === null || dias >= DIAS_AVISO_COPIA)
    ? `<button class="aviso-copia" id="i-copia">⚠ ${dias === null ? 'Todavía no has hecho ninguna copia de seguridad.' : `Hace ${dias} días que no haces una copia de seguridad.`} Toca aquí para hacerla.</button>` : '';

  const chips = [
    ...(bajos.length ? [['Poco stock', `⚠ Poco stock (${bajos.length})`]] : []),
    ['Todas', 'Todas'],
    ...CATEGORIAS.map(c => [c, c])
  ];
  $('#vista').innerHTML = `
    <h2>Inventario</h2>
    ${avisoCopia}
    <p class="nota">${activos.length} producto${activos.length === 1 ? '' : 's'} · ${totalAlm} unidades en almacén. Para agregar mercancía ve a “Entrada”.</p>
    <div class="barra"><input id="buscar" type="search" placeholder="Buscar producto…" value="${esc(estado.busqueda)}" autocomplete="off"></div>
    <div class="chips">${chips.map(([v, t]) => `<button class="chip${v === estado.categoria ? ' on' : ''}${v === 'Poco stock' ? ' alerta-chip' : ''}" data-c="${esc(v)}">${esc(t)}</button>`).join('')}</div>
    <div id="lista"></div>`;
  $('#buscar').oninput = e => { estado.busqueda = e.target.value; pintarLista(); };
  $$('.chip').forEach(b => { b.onclick = () => { estado.categoria = b.dataset.c; vistaInventario(); }; });
  const bc = $('#i-copia');
  if (bc) bc.onclick = () => { estado.pestana = 'mas'; estado.sub = 'copia'; pintar(); window.scrollTo(0, 0); };
  pintarLista();
}

function textoPrecios(p) {
  const lista = p.presentaciones.filter(x => x.precioVenta != null);
  if (!lista.length) return '';
  return lista.map(x => `${esc(x.nombre)}${x.unidades > 1 ? ` (${x.unidades} u)` : ''} <b>${din(x.precioVenta)}</b>`).join(' · ');
}

function pintarLista() {
  const q = norm(estado.busqueda);
  const st = mapaStock();
  const lista = estado.productos
    .filter(p => p.activo !== false
      && (estado.categoria === 'Todas' || (estado.categoria === 'Poco stock' ? esPoco(p, st) : p.categoria === estado.categoria))
      && norm(p.nombre).includes(q))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const cont = $('#lista');
  if (!lista.length) {
    cont.innerHTML = `<p class="vacio">${estado.productos.some(p => p.activo !== false)
      ? 'No hay productos con ese filtro.'
      : 'Aún no hay productos. Ve a “Entrada” para registrar el primero.'}</p>`;
    return;
  }
  cont.innerHTML = lista.map(p => {
    const s = st[p.id] || { almacen: 0, cafeteria: 0 };
    const poco = esPoco(p, st);
    const precios = textoPrecios(p) || 'Sin precio de venta todavía';
    return `<div class="tarjeta${poco ? ' poco' : ''}" data-id="${esc(p.id)}">
      <div class="fila"><b>${esc(p.nombre)}</b><span class="etiqueta">${esc(p.categoria)}</span></div>
      <div class="precios"><b>En almacén: ${s.almacen} u</b> · En cafetería: ${s.cafeteria} u</div>
      ${poco ? `<div class="alerta">⚠ Poco stock: el mínimo es ${p.stockMinimo} u</div>` : ''}
      <div class="stock">${precios}</div>
    </div>`;
  }).join('');
  $$('.tarjeta', cont).forEach(t => { t.onclick = () => verProducto(t.dataset.id); });
}

function verProducto(id) {
  const p = estado.productos.find(x => x.id === id);
  if (!p) return;
  const s = mapaStock()[id] || { almacen: 0, cafeteria: 0 };
  const lotes = estado.lotes.filter(l => l.productoId === id).sort((a, b) => b.fecha - a.fecha);
  abrirPanel(`
    <h2>${esc(p.nombre)}</h2>
    <p class="nota">${esc(p.categoria)}</p>
    <p><b>En almacén: ${s.almacen} u</b> · En cafetería: ${s.cafeteria} u</p>
    <p class="nota">Aviso de stock mínimo: ${p.stockMinimo > 0 ? `${p.stockMinimo} u o menos en almacén` : 'sin aviso'}<br>Precios de venta: ${textoPrecios(p) || 'sin precio todavía (se fija al enviar a cafetería)'}</p>
    <h2 style="font-size:16px">Entradas (lotes)</h2>
    ${lotes.length ? `<p class="nota">Toca una entrada para corregir su precio o anularla.</p><ul class="lista-simple">${lotes.map(l => {
      const por = l.unidadesPor || (l.cantidad ? l.unidades / l.cantidad : 1);
      const titulo = l.presentacion === 'Ajuste'
        ? `Ajuste ${l.unidades > 0 ? '+' : ''}${l.unidades} u (${esc(l.motivo || 'ajuste')})`
        : `${l.cantidad} × ${esc(l.presentacion)}${por > 1 ? ` de ${por} u` : ''}`;
      return `<li class="clic" data-l="${esc(l.id)}">${esc(fechaCorta(l.fecha))} · ${titulo} · costo por unidad <b>${dinU(l.costoTotal / l.unidades)}</b>
        <small>Pagado ${din(l.costoTotal)} · ${l.almacen} u en almacén · ${l.cafeteria} u enviadas a cafetería</small></li>`;
    }).join('')}</ul>` : '<p class="nota">Todavía no hay entradas.</p>'}
    <div class="acciones">
      <button class="sec" id="v-ajuste">Ajustar inventario</button>
      <button class="sec" id="v-edit">Editar</button>
    </div>
    <div class="acciones"><button class="sec" id="v-cerrar">Cerrar</button></div>
    <button class="peligro" id="v-arch">Archivar producto</button>`);
  $('#v-cerrar').onclick = cerrarPanel;
  $('#v-edit').onclick = () => formEditar(id);
  $('#v-ajuste').onclick = () => formAjuste(id);
  $$('.hoja li.clic').forEach(li => { li.onclick = () => verLote(li.dataset.l); });
  $('#v-arch').onclick = async () => {
    const adv = s.almacen + s.cafeteria > 0
      ? `Todavía hay ${s.almacen} u en almacén y ${s.cafeteria} u en cafetería. ` : '';
    if (!confirm(`${adv}¿Archivar “${p.nombre}”? Dejará de aparecer en el inventario.`)) return;
    try {
      await DB.editarProducto(id, { activo: false });
      cerrarPanel();
      aviso('Producto archivado');
      await recargar();
    } catch (e) {
      aviso(e.message || 'No se pudo archivar.', true);
    }
  };
}

function formEditar(id) {
  const p = estado.productos.find(x => x.id === id);
  if (!p) return;
  const cats = CATEGORIAS.includes(p.categoria) ? CATEGORIAS : [...CATEGORIAS, p.categoria];
  abrirPanel(`
    <h2>Editar producto</h2>
    <label>Nombre<input id="x-nom" value="${esc(p.nombre)}" autocomplete="off"></label>
    <label>Categoría<select id="x-cat">${cats.map(c => `<option${c === p.categoria ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <label>Avisar cuando en almacén queden esta cantidad de unidades o menos (0 = sin aviso)<input id="x-min" inputmode="numeric" value="${p.stockMinimo || 0}" autocomplete="off"></label>
    <p class="nota">Si cambias el nombre o la categoría, queda anotado como cambio pendiente de sincronizar. El stock mínimo es solo tuyo: no se sincroniza.</p>
    <div class="acciones">
      <button class="sec" id="x-cancel">Cancelar</button>
      <button class="primario" id="x-ok">Guardar</button>
    </div>`);
  $('#x-cancel').onclick = () => verProducto(id);
  $('#x-ok').onclick = async () => {
    const min = aEnteroCero($('#x-min').value);
    if (min === null) return aviso('El stock mínimo debe ser un número entero (0 si no quieres aviso).', true);
    try {
      await DB.editarProducto(id, { nombre: $('#x-nom').value, categoria: $('#x-cat').value, stockMinimo: min });
      cerrarPanel();
      aviso('Cambios guardados');
      await recargar();
    } catch (e) {
      aviso(e.message || 'No se pudo guardar.', true);
    }
  };
}

function formAjuste(id) {
  const p = estado.productos.find(x => x.id === id);
  if (!p) return;
  const actual = (mapaStock()[id] || { almacen: 0 }).almacen;
  abrirPanel(`
    <h2>Ajustar inventario</h2>
    <p><b>${esc(p.nombre)}</b></p>
    <p class="nota">Según el sistema hay <b>${actual} u</b> en almacén. Cuenta lo que hay de verdad y escribe esa cantidad: la app calcula la diferencia. Quedará anotado el motivo.</p>
    <label>Cantidad real en almacén (unidades)<input id="a-real" inputmode="numeric" placeholder="Ej: ${actual}" autocomplete="off"></label>
    <label>Motivo<select id="a-mot">${DB.MOTIVOS.map(m => `<option>${esc(m)}</option>`).join('')}</select></label>
    <label>Nota (obligatoria si el motivo es “Otro”)<input id="a-nota" autocomplete="off"></label>
    <div id="a-info" class="info"></div>
    <div class="acciones">
      <button class="sec" id="a-cancel">Cancelar</button>
      <button class="primario" id="a-ok">Aplicar ajuste</button>
    </div>`);
  const info = () => {
    const real = aEnteroCero($('#a-real').value);
    const caja = $('#a-info');
    if (real === null) { caja.textContent = ''; return; }
    const dif = real - actual;
    if (dif === 0) { caja.textContent = 'El conteo coincide con el sistema: no hay nada que ajustar.'; return; }
    if (dif < 0) {
      const costo = costoFIFO(id, -dif);
      caja.innerHTML = `Faltan <b>${-dif}</b> unidades: se descuentan de los lotes más viejos${costo != null ? ` · pérdida al costo <b>${din(Math.round(costo))}</b>` : ''}.`;
    } else {
      const cu = costoUltimaCompra(id);
      caja.innerHTML = `Sobran <b>${dif}</b> unidades: se suman como un lote de ajuste${cu != null ? ` valorado al costo de la última compra (${dinU(cu)} por unidad)` : ''}.`;
    }
  };
  $('#a-real').addEventListener('input', info);
  $('#a-cancel').onclick = () => verProducto(id);
  $('#a-ok').onclick = async () => {
    const real = aEnteroCero($('#a-real').value);
    if (real === null) return aviso('Escribe la cantidad real (un número entero, 0 o más).', true);
    try {
      const r = await DB.ajustarAlmacen({ productoId: id, real, motivo: $('#a-mot').value, nota: $('#a-nota').value });
      cerrarPanel();
      aviso(`Ajuste aplicado: ${r.diferencia > 0 ? '+' : ''}${r.diferencia} u`);
      await recargar();
    } catch (e) {
      aviso(e.message || 'No se pudo aplicar el ajuste.', true);
    }
  };
}

function verLote(loteId) {
  const l = estado.lotes.find(x => x.id === loteId);
  if (!l) return;
  const p = estado.productos.find(x => x.id === l.productoId);
  const por = l.unidadesPor || (l.cantidad ? l.unidades / l.cantidad : 1);
  const esAjuste = l.presentacion === 'Ajuste';
  const intacta = !esAjuste && l.almacen === l.unidades && l.cafeteria === 0;
  const precioActual = l.cantidad ? din(l.costoTotal / l.cantidad) : din(l.costoTotal);
  abrirPanel(`
    <h2>Entrada del ${esc(fechaCorta(l.fecha))}</h2>
    <p><b>${esc(p ? p.nombre : '?')}</b><br>${esAjuste ? `Ajuste ${l.unidades > 0 ? '+' : ''}${l.unidades} u (${esc(l.motivo || 'ajuste')})` : `${l.cantidad} × ${esc(l.presentacion)}${por > 1 ? ` de ${por} u` : ''}`} · ${l.unidades} u</p>
    <p class="nota">Costo por unidad ${dinU(l.costoTotal / l.unidades)} · pagado ${din(l.costoTotal)}<br>${l.almacen} u en almacén · ${l.cafeteria} u enviadas a cafetería</p>
    ${esAjuste ? '<p class="nota">Los ajustes no se corrigen ni se anulan: si te equivocaste, haz otro ajuste.</p>' : `
    <label>Precio de compra correcto (de cada ${esc(nombreTipo(l.presentacion))})<input id="l-precio" inputmode="decimal" value="${precioActual}" autocomplete="off"></label>
    <button class="primario grande" id="l-guardar">Guardar precio corregido</button>
    ${intacta ? '<button class="peligro" id="l-anular">Anular esta entrada</button>' : '<p class="nota">Esta entrada ya se usó (hay unidades enviadas o ajustadas), por eso no se puede anular. Si hay diferencia de cantidad, usa “Ajustar inventario”.</p>'}`}
    <div class="acciones"><button class="sec" id="l-volver">Volver</button></div>`);
  $('#l-volver').onclick = () => verProducto(l.productoId);
  const g = $('#l-guardar');
  if (g) g.onclick = async () => {
    const precio = aCentavos($('#l-precio').value);
    if (!precio) return aviso('Escribe el precio de compra (mayor que 0, con máximo 2 decimales).', true);
    try {
      await DB.corregirCostoLote({ loteId, costoTotal: Math.round(l.cantidad * precio) });
      aviso('Precio corregido');
      await recargar();
      verProducto(l.productoId);
    } catch (e) {
      aviso(e.message || 'No se pudo corregir.', true);
    }
  };
  const a = $('#l-anular');
  if (a) a.onclick = async () => {
    if (!confirm('¿Anular esta entrada? Las unidades dejarán de estar en el almacén. Quedará anotado en el registro.')) return;
    try {
      await DB.anularEntrada(loteId);
      aviso('Entrada anulada');
      await recargar();
      verProducto(l.productoId);
    } catch (e) {
      aviso(e.message || 'No se pudo anular.', true);
    }
  };
}

/* ---------- entrada al almacén ---------- */

function vistaEntrada() {
  const st = mapaStock();
  const activos = estado.productos.filter(p => p.activo !== false).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  $('#vista').innerHTML = `
    <h2>Entrada al almacén</h2>
    <label>Producto<input id="e-nom" list="e-lista" placeholder="Escribe el nombre o elígelo de la lista" autocomplete="off"></label>
    <datalist id="e-lista">${activos.map(p => `<option value="${esc(p.nombre)}"></option>`).join('')}</datalist>
    <div id="e-estado" class="nota"></div>
    <div id="e-catwrap" hidden><label>Categoría del producto nuevo<select id="e-cat">${CATEGORIAS.map(c => `<option>${esc(c)}</option>`).join('')}</select></label></div>
    <label>Entra por<select id="e-tipo">${TIPOS.map(t => `<option>${t}</option>`).join('')}</select></label>
    <div id="e-unwrap" hidden><label><span id="e-unt">Unidades por caja</span><input id="e-un" inputmode="numeric" placeholder="Ej: 24" autocomplete="off"></label></div>
    <label><span id="e-cant-t">Cantidad</span><input id="e-cant" inputmode="numeric" placeholder="Ej: 2" autocomplete="off"></label>
    <label><span id="e-pre-t">Precio de compra</span><input id="e-precio" inputmode="decimal" placeholder="Ej: 24.00" autocomplete="off"></label>
    <label>Avisar cuando en almacén queden esta cantidad de unidades o menos (opcional, 0 = sin aviso)<input id="e-min" inputmode="numeric" placeholder="Ej: 24" autocomplete="off"></label>
    <div id="e-info" class="info"></div>
    <button class="primario grande" id="e-ok">Registrar entrada</button>`;

  let ult = '';
  let ultProd = null;
  const productoActual = () => {
    const q = norm($('#e-nom').value);
    return q ? estado.productos.find(p => norm(p.nombre) === q) : undefined;
  };

  const refrescar = () => {
    const p = productoActual();
    const tipo = $('#e-tipo').value;
    const nombre = $('#e-nom').value.trim();

    const clave = (p ? p.id : '') + '|' + tipo;
    if (clave !== ult) { ult = clave; $('#e-un').value = unidadesConocidas(p, tipo); }
    const idProd = p ? p.id : '';
    if (idProd !== ultProd) { ultProd = idProd; $('#e-min').value = p && p.stockMinimo ? String(p.stockMinimo) : ''; }

    $('#e-catwrap').hidden = !(nombre && !p);
    $('#e-unwrap').hidden = tipo === 'Unidad';
    $('#e-unt').textContent = `Unidades por ${nombreTipo(tipo)}`;
    $('#e-cant-t').textContent = `Cantidad de ${nombreTipo(tipo, true)}`;
    $('#e-pre-t').textContent = `Precio de compra de cada ${nombreTipo(tipo)}`;

    let estadoTxt = '';
    if (nombre && !p) estadoTxt = '➕ Producto nuevo: se creará al registrar la entrada. Elige su categoría.';
    else if (p && p.activo === false) estadoTxt = 'Este producto estaba archivado: se reactivará con esta entrada.';
    else if (p) estadoTxt = `Producto existente · en almacén ahora: ${(st[p.id] || { almacen: 0 }).almacen} u`;
    $('#e-estado').textContent = estadoTxt;

    const cant = aEntero($('#e-cant').value);
    const por = tipo === 'Unidad' ? 1 : aEntero($('#e-un').value);
    const precio = aCentavos($('#e-precio').value);
    let t = '';
    if (cant && por) {
      t = `Entran <b>${cant * por}</b> unidades`;
      if (precio) t += ` · costo por unidad <b>${dinU(precio / por)}</b> · total pagado ${din(Math.round(cant * precio))}`;
    }
    $('#e-info').innerHTML = t;
  };

  ['#e-nom', '#e-tipo', '#e-un', '#e-cant', '#e-precio', '#e-min'].forEach(s => {
    $(s).addEventListener('input', refrescar);
    $(s).addEventListener('change', refrescar);
  });
  refrescar();

  $('#e-ok').onclick = async () => {
    const nombre = $('#e-nom').value.trim().replace(/\s+/g, ' ');
    if (!nombre) return aviso('Escribe el nombre del producto.', true);
    const tipo = $('#e-tipo').value;
    const por = tipo === 'Unidad' ? 1 : aEntero($('#e-un').value);
    if (!por || (tipo !== 'Unidad' && por < 2)) return aviso(`Escribe cuántas unidades trae cada ${nombreTipo(tipo)} (2 o más).`, true);
    const cant = aEntero($('#e-cant').value);
    if (!cant) return aviso(`La cantidad de ${nombreTipo(tipo, true)} debe ser un número entero mayor que 0.`, true);
    const precio = aCentavos($('#e-precio').value);
    if (!precio) return aviso('Falta el precio de compra (mayor que 0, con máximo 2 decimales).', true);
    const minTxt = $('#e-min').value.trim();
    let min = null;
    if (minTxt !== '') {
      min = aEnteroCero(minTxt);
      if (min === null) return aviso('El aviso de stock mínimo debe ser un número entero (0 si no quieres aviso).', true);
    }

    const boton = $('#e-ok');
    boton.disabled = true;
    try {
      const r = await DB.registrarEntrada({
        nombre, categoria: $('#e-cat').value, tipo, unidadesPor: por, cantidad: cant, precioCompra: precio, stockMinimo: min
      });
      aviso(`${r.nuevo ? 'Producto nuevo creado. ' : ''}Entrada registrada: ${cant} ${nombreTipo(tipo, cant !== 1)} de ${r.producto.nombre}`);
      await recargar();
    } catch (e) {
      boton.disabled = false;
      aviso(e.message || 'No se pudo guardar.', true);
    }
  };
}

/* ---------- salida a cafetería ---------- */

function vistaSalida() {
  const st = mapaStock();
  const disp = estado.productos
    .filter(p => p.activo !== false && (st[p.id] ? st[p.id].almacen : 0) > 0)
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));

  if (!disp.length) {
    $('#vista').innerHTML = '<h2>Salida a cafetería</h2><p class="vacio">No hay mercancía en almacén. Primero registra una entrada.</p>';
    return;
  }

  $('#vista').innerHTML = `
    <h2>Salida a cafetería</h2>
    <label>Buscar producto<input id="s-buscar" type="search" autocomplete="off" placeholder="Escribe parte del nombre"></label>
    <label>Producto<select id="s-prod" size="6"></select></label>
    <label>Sale por<select id="s-tipo">${TIPOS.map(t => `<option>${t}</option>`).join('')}</select></label>
    <div id="s-unwrap" hidden><label><span id="s-unt">Unidades por caja</span><input id="s-un" inputmode="numeric" placeholder="Ej: 24" autocomplete="off"></label></div>
    <label><span id="s-cant-t">Cantidad</span><input id="s-cant" inputmode="numeric" placeholder="Ej: 1" autocomplete="off"></label>
    <label><span id="s-pre-t">Precio de venta</span><input id="s-precio" inputmode="decimal" placeholder="Ej: 45.00" autocomplete="off"></label>
    <div id="s-info" class="info"></div>
    <button class="primario grande" id="s-ok">Enviar a cafetería</button>`;

  const selProd = $('#s-prod');
  const prodActual = () => disp.find(p => p.id === selProd.value);
  let ult = '';

  const refrescar = () => {
    const p = prodActual();
    const tipo = $('#s-tipo').value;

    const clave = (p ? p.id : '') + '|' + tipo;
    if (clave !== ult) {
      ult = clave;
      $('#s-un').value = unidadesConocidas(p, tipo);
      const pr = p && p.presentaciones.find(x => x.nombre === tipo);
      $('#s-precio').value = pr && pr.precioVenta != null ? din(pr.precioVenta) : '';
    }

    $('#s-unwrap').hidden = tipo === 'Unidad';
    $('#s-unt').textContent = `Unidades por ${nombreTipo(tipo)}`;
    $('#s-cant-t').textContent = `Cantidad de ${nombreTipo(tipo, true)}`;
    $('#s-pre-t').textContent = `Precio de venta de cada ${nombreTipo(tipo)}`;

    if (!p) { $('#s-info').textContent = ''; return; }
    const s = st[p.id] || { almacen: 0, cafeteria: 0 };
    const cant = aEntero($('#s-cant').value);
    const por = tipo === 'Unidad' ? 1 : aEntero($('#s-un').value);
    const precio = aCentavos($('#s-precio').value);
    let t = `En almacén: ${s.almacen} u · En cafetería: ${s.cafeteria} u`;
    if (cant && por) {
      const u = cant * por;
      t += `<br>Se pasan <b>${u}</b> unidades`;
      t += u > s.almacen ? ' — <b class="mal">no alcanza en almacén</b>' : ` · en almacén quedarán ${s.almacen - u} u`;
    }
    if (precio && por) {
      const precioU = precio / por;
      t += `<br>Cada unidad sale a <b>${dinU(precioU)}</b>` + (cant ? ` · total ${din(Math.round(cant * precio))}` : '');
      const pr = p.presentaciones.find(x => x.nombre === tipo);
      if (pr && pr.precioVenta != null && pr.precioVenta !== precio) {
        t += `<br><b>Cambia el precio de venta:</b> ${din(pr.precioVenta)} → ${din(precio)}`;
      }
      // costo y margen según los lotes
      const costo = cant ? costoFIFO(p.id, cant * por) : null;
      if (costo != null) {
        const cu = costo / (cant * por);
        const margen = precioU - cu;
        const pct = precioU > 0 ? Math.round(margen / precioU * 100) : 0;
        t += `<br>Costo por unidad (según los lotes): <b>${dinU(cu)}</b> · margen <b>${dinU(margen)}</b> (${pct}%)`;
        if (margen < 0) t += `<br><b class="mal">⚠ Vendes por debajo del costo: pierdes ${dinU(-margen)} por unidad.</b>`;
      }
      const rep = costoUltimaCompra(p.id);
      if (rep != null && precioU < rep && !(costo != null && precioU < costo / (cant * por))) {
        t += `<br><b class="mal">⚠ La última compra te costó ${dinU(rep)} por unidad: con este precio no podrías reponer.</b>`;
      }
    }
    $('#s-info').innerHTML = t;
  };

  const llenarProductos = () => {
    const q = norm($('#s-buscar').value);
    const previo = selProd.value;
    const lista = disp.filter(p => norm(p.nombre).includes(q));
    selProd.innerHTML = lista.map(p => `<option value="${esc(p.id)}">${esc(p.nombre)} — ${st[p.id].almacen} u</option>`).join('');
    if (lista.some(p => p.id === previo)) selProd.value = previo;
    else if (lista.length) selProd.selectedIndex = 0;
    refrescar();
  };

  $('#s-buscar').addEventListener('input', llenarProductos);
  selProd.addEventListener('change', refrescar);
  ['#s-tipo', '#s-un', '#s-cant', '#s-precio'].forEach(s => {
    $(s).addEventListener('input', refrescar);
    $(s).addEventListener('change', refrescar);
  });
  llenarProductos();

  $('#s-ok').onclick = async () => {
    const p = prodActual();
    if (!p) return aviso('Elige un producto.', true);
    const tipo = $('#s-tipo').value;
    const por = tipo === 'Unidad' ? 1 : aEntero($('#s-un').value);
    if (!por || (tipo !== 'Unidad' && por < 2)) return aviso(`Escribe cuántas unidades trae cada ${nombreTipo(tipo)} (2 o más).`, true);
    const cant = aEntero($('#s-cant').value);
    if (!cant) return aviso(`La cantidad de ${nombreTipo(tipo, true)} debe ser un número entero mayor que 0.`, true);
    const precio = aCentavos($('#s-precio').value);
    if (!precio) return aviso('Falta el precio de venta (mayor que 0, con máximo 2 decimales).', true);

    const costo = costoFIFO(p.id, cant * por);
    if (costo != null && precio / por < costo / (cant * por)) {
      const cu = costo / (cant * por);
      if (!confirm(`Vas a vender por debajo del costo: cada unidad te costó ${dinU(cu)} y la vendes a ${dinU(precio / por)}.\n\n¿Enviar de todas formas?`)) return;
    }

    const boton = $('#s-ok');
    boton.disabled = true;
    try {
      await DB.enviarACafeteria({ productoId: p.id, tipo, unidadesPor: por, cantidad: cant, precioVenta: precio });
      aviso(`Enviado a cafetería: ${cant} ${nombreTipo(tipo, cant !== 1)} de ${p.nombre}`);
      await recargar();
    } catch (e) {
      boton.disabled = false;
      aviso(e.message || 'No se pudo guardar.', true);
    }
  };
}

/* ---------- más: dependientes, ajustes, registro y copia de seguridad ---------- */

function vistaMas() {
  if (estado.sub === 'dependientes') return vistaDependientes();
  if (estado.sub === 'ajustes') return vistaAjustes();
  if (estado.sub === 'registro') return vistaRegistro();
  if (estado.sub === 'copia') return vistaCopia();
  const vivos = estado.dependientes.filter(d => !d.eliminado);
  const activos = vivos.filter(d => d.activo).length;
  $('#vista').innerHTML = `
    <h2>Más opciones</h2>
    <div class="tarjeta" id="m-deps"><b>Dependientes</b><div class="stock">${vivos.length ? `${activos} activo${activos === 1 ? '' : 's'} de ${vivos.length} · nombres y códigos` : 'Todavía no hay dependientes'}</div></div>
    <div class="tarjeta" id="m-ajustes"><b>Ajustes</b><div class="stock">Nombre del establecimiento y contraseña del administrador</div></div>
    <div class="tarjeta" id="m-registro"><b>Registro de movimientos</b><div class="stock">Todo lo que entra, sale, se ajusta, se corrige o cambia de precio, con fecha.</div></div>
    <div class="tarjeta" id="m-copia"><b>Copia de seguridad</b><div class="stock">Última copia: ${estado.ultimaCopia ? esc(fechaHora(estado.ultimaCopia)) : 'ninguna todavía'}</div></div>`;
  $('#m-deps').onclick = () => { estado.sub = 'dependientes'; pintar(); };
  $('#m-ajustes').onclick = () => { estado.sub = 'ajustes'; pintar(); };
  $('#m-registro').onclick = () => { estado.sub = 'registro'; estado.limiteReg = 100; pintar(); };
  $('#m-copia').onclick = () => { estado.sub = 'copia'; pintar(); };
}

function volverAMas() { estado.sub = ''; pintar(); window.scrollTo(0, 0); }

/* ---------- dependientes ---------- */

function codigoAleatorio() {
  const usados = new Set(estado.dependientes.filter(d => !d.eliminado).map(d => d.codigo));
  for (let i = 0; i < 500; i++) {
    const c = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    if (!usados.has(c)) return c;
  }
  return '';
}

function vistaDependientes() {
  const vivos = estado.dependientes.filter(d => !d.eliminado).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const elim = estado.dependientes.filter(d => d.eliminado).sort((a, b) => (b.fechaEliminado || 0) - (a.fechaEliminado || 0));
  $('#vista').innerHTML = `
    <button class="sec volver" id="d-volver">← Más</button>
    <h2>Dependientes</h2>
    <p class="nota">Cada dependiente entra con su nombre y su código de 6 números, y con ese mismo código firma el cambio de turno. Los cambios llegan a la tablet de los dependientes en la próxima sincronización. Si eliminas a un dependiente, sus ventas ya registradas se conservan.</p>
    <button class="primario grande" id="d-nuevo">+ Nuevo dependiente</button>
    ${vivos.length ? vivos.map(d => `
      <div class="tarjeta${d.activo ? '' : ' inactivo'}">
        <b>${esc(d.nombre)}</b> <span class="nota">${d.activo ? '· Activo' : '· Desactivado'}</span>
        <div class="codigo">Código: <b>${esc(d.codigo)}</b></div>
        <div class="acciones">
          <button class="sec" data-editar="${esc(d.id)}">Editar</button>
          <button class="sec" data-estado="${esc(d.id)}">${d.activo ? 'Desactivar' : 'Activar'}</button>
        </div>
      </div>`).join('') : '<p class="vacio">Todavía no hay dependientes. Crea el primero.</p>'}
    ${elim.length ? `<button class="enlace" id="d-elim">${estado.verElim ? 'Ocultar' : 'Ver'} eliminados (${elim.length})</button>` : ''}
    ${estado.verElim ? `<ul class="lista-simple">${elim.map(d => `<li>${esc(d.nombre)}<small>Eliminado el ${esc(d.fechaEliminado ? fechaCorta(d.fechaEliminado) : '—')} · sus ventas se conservan</small></li>`).join('')}</ul>` : ''}`;
  $('#d-volver').onclick = volverAMas;
  $('#d-nuevo').onclick = () => formDependiente(null);
  $$('[data-editar]').forEach(b => { b.onclick = () => formDependiente(b.dataset.editar); });
  $$('[data-estado]').forEach(b => {
    b.onclick = async () => {
      const d = estado.dependientes.find(x => x.id === b.dataset.estado);
      if (!d) return;
      try {
        await DB.cambiarEstadoDependiente(d.id, !d.activo);
        aviso(d.activo ? 'Desactivado: ya no podrá entrar' : 'Activado');
        await recargar();
      } catch (e) { aviso(e.message || 'No se pudo cambiar.', true); }
    };
  });
  const e = $('#d-elim');
  if (e) e.onclick = () => { estado.verElim = !estado.verElim; pintar(); };
}

function formDependiente(id) {
  const d = id ? estado.dependientes.find(x => x.id === id && !x.eliminado) : null;
  if (id && !d) return;
  abrirPanel(`
    <h2>${d ? 'Editar dependiente' : 'Nuevo dependiente'}</h2>
    <label>Nombre<input id="d-nombre" value="${esc(d ? d.nombre : '')}" maxlength="40" autocomplete="off"></label>
    <label>Código (6 números)<input id="d-codigo" inputmode="numeric" maxlength="6" value="${esc(d ? d.codigo : codigoAleatorio())}" autocomplete="off"></label>
    <button class="sec" id="d-gen">Generar otro código</button>
    <p class="nota">El código es secreto: con él entra y firma. No lo pongas fácil (nada de 123456). Los cambios llegan a su tablet en la próxima sincronización.</p>
    <div class="acciones"><button class="sec" id="d-cancelar">Cancelar</button><button class="primario" id="d-guardar">Guardar</button></div>
    ${d ? '<button class="peligro grande" id="d-eliminar" style="margin-top:18px">Eliminar dependiente</button>' : ''}`);
  const cod = $('#d-codigo');
  cod.oninput = () => { cod.value = cod.value.replace(/\D/g, '').slice(0, 6); };
  $('#d-gen').onclick = () => { cod.value = codigoAleatorio(); };
  $('#d-cancelar').onclick = cerrarPanel;
  $('#d-guardar').onclick = async () => {
    try {
      await DB.guardarDependiente({ id: d ? d.id : undefined, nombre: $('#d-nombre').value, codigo: cod.value });
      cerrarPanel();
      aviso('Guardado');
      await recargar();
    } catch (e) { aviso(e.message || 'No se pudo guardar.', true); }
  };
  const del = $('#d-eliminar');
  if (del) del.onclick = async () => {
    if (!confirm(`¿Eliminar a ${d.nombre}? Dejará de poder entrar. Sus ventas ya registradas se conservan.`)) return;
    try {
      await DB.eliminarDependiente(d.id);
      cerrarPanel();
      aviso('Eliminado (su historial se conserva)');
      await recargar();
    } catch (e) { aviso(e.message || 'No se pudo eliminar.', true); }
  };
}

/* ---------- ajustes ---------- */

function textoFallo(r) {
  if (r.espera) return `Demasiados intentos. Espera ${r.espera >= 60 ? Math.ceil(r.espera / 60) + ' min' : r.espera + ' s'} y vuelve a probar.`;
  return `Contraseña incorrecta. Te quedan ${r.restan} intento${r.restan === 1 ? '' : 's'} antes de una espera.`;
}

function vistaAjustes() {
  $('#vista').innerHTML = `
    <button class="sec volver" id="a-volver">← Más</button>
    <h2>Ajustes</h2>
    <h3>Establecimiento</h3>
    <label>Nombre<input id="a-nombre" value="${esc(estado.establecimiento)}" maxlength="60" autocomplete="off"></label>
    <button class="primario" id="a-guardar-nombre">Guardar nombre</button>

    <h3 style="margin-top:26px">Cambiar contraseña</h3>
    <label>Contraseña actual<input id="a-actual" type="password" autocomplete="current-password"></label>
    <label>Contraseña nueva (mínimo ${Seg.MIN} caracteres)<input id="a-nueva" type="password" autocomplete="new-password"></label>
    <label>Repite la contraseña nueva<input id="a-nueva2" type="password" autocomplete="new-password"></label>
    <button class="primario" id="a-cambiar">Cambiar contraseña</button>

    <h3 style="margin-top:26px">Código de recuperación</h3>
    <p class="nota">Si olvidas la contraseña, este código es la única forma de entrar. Al generar uno nuevo, el anterior deja de valer.</p>
    <label>Contraseña actual<input id="a-rec-pass" type="password" autocomplete="current-password"></label>
    <button class="sec" id="a-rec">Generar código de recuperación nuevo</button>

    <button class="sec grande" id="a-bloquear" style="margin-top:26px">Bloquear ahora</button>`;
  $('#a-volver').onclick = volverAMas;
  $('#a-bloquear').onclick = bloquear;

  $('#a-guardar-nombre').onclick = async () => {
    try {
      await DB.guardarEstablecimiento($('#a-nombre').value);
      aviso('Nombre guardado');
      await recargar();
    } catch (e) { aviso(e.message || 'No se pudo guardar.', true); }
  };

  $('#a-cambiar').onclick = async () => {
    const actual = $('#a-actual').value, n1 = $('#a-nueva').value, n2 = $('#a-nueva2').value;
    if (!actual) return aviso('Escribe la contraseña actual.', true);
    if (n1 !== n2) return aviso('La contraseña nueva no coincide en las dos casillas.', true);
    try {
      const r = await Seg.cambiar(actual, n1);
      if (!r.ok) return aviso(textoFallo(r), true);
      $('#a-actual').value = $('#a-nueva').value = $('#a-nueva2').value = '';
      aviso('Contraseña cambiada');
      await recargar();
    } catch (e) { aviso(e.message || 'No se pudo cambiar.', true); }
  };

  $('#a-rec').onclick = async () => {
    const pass = $('#a-rec-pass').value;
    if (!pass) return aviso('Escribe la contraseña actual.', true);
    try {
      const r = await Seg.nuevoCodigoRecuperacion(pass);
      if (!r.ok) return aviso(textoFallo(r), true);
      $('#a-rec-pass').value = '';
      pantallaCodigoRecuperacion(r.codigo, () => { ocultarBloqueo(); recargar(); });
    } catch (e) { aviso(e.message || 'No se pudo generar.', true); }
  };
}

async function vistaRegistro() {
  $('#vista').innerHTML = `
    <button class="sec volver" id="r-volver">← Más</button>
    <h2>Registro de movimientos</h2>
    <p class="nota">Aquí solo se añaden movimientos: ninguna pantalla de la app permite editarlos o borrarlos.</p>
    <div class="barra"><input id="r-buscar" type="search" placeholder="Buscar (producto, motivo…)" value="${esc(estado.filtroReg)}" autocomplete="off"></div>
    <div id="r-lista"><p class="vacio">Cargando…</p></div>`;
  $('#r-volver').onclick = volverAMas;
  let movs;
  try { movs = await DB.listarMovimientos(); } catch (e) { movs = []; }
  const pintarMovs = () => {
    const cont = $('#r-lista');
    if (!cont) return;
    const q = norm(estado.filtroReg);
    const lista = movs.filter(m => norm(`${m.texto} ${m.producto || ''} ${m.tipo}`).includes(q));
    if (!lista.length) { cont.innerHTML = `<p class="vacio">${movs.length ? 'No hay movimientos con ese texto.' : 'Todavía no hay movimientos.'}</p>`; return; }
    const ver = lista.slice(0, estado.limiteReg);
    cont.innerHTML = `<ul class="lista-simple">${ver.map(m => `<li>${esc(m.texto)}<small>${esc(fechaHora(m.fecha))}</small></li>`).join('')}</ul>`
      + (lista.length > ver.length ? `<button class="sec grande" id="r-mas">Mostrar más (${lista.length - ver.length} restantes)</button>` : '');
    const mas = $('#r-mas');
    if (mas) mas.onclick = () => { estado.limiteReg += 100; pintarMovs(); };
  };
  const buscar = $('#r-buscar');
  if (!buscar) return;
  buscar.oninput = e => { estado.filtroReg = e.target.value; estado.limiteReg = 100; pintarMovs(); };
  pintarMovs();
}

function vistaCopia() {
  const puedeCompartir = !!(navigator.canShare && typeof File === 'function' && (() => {
    try { return navigator.canShare({ files: [new File(['{}'], 'x.json', { type: 'application/json' })] }); } catch (e) { return false; }
  })());
  $('#vista').innerHTML = `
    <button class="sec volver" id="c-volver">← Más</button>
    <h2>Copia de seguridad</h2>
    <p class="nota">Todo lo que registras vive solo en este dispositivo. Si se borran los datos del navegador o se pierde la tablet, sin copia se pierde todo. La copia incluye productos, entradas, precios, cambios pendientes, el registro y los dependientes con sus códigos. <b>No la compartas con los dependientes</b>: llevan los códigos a la vista. La contraseña de administrador no va en la copia.</p>
    <p>Última copia: <b>${estado.ultimaCopia ? esc(fechaHora(estado.ultimaCopia)) : 'ninguna todavía'}</b></p>
    <button class="primario grande" id="c-bajar">Guardar copia en el dispositivo</button>
    ${puedeCompartir ? '<button class="sec grande" id="c-enviar">Enviar copia (WhatsApp, Bluetooth…)</button>' : ''}
    <h2 style="margin-top:24px">Restaurar una copia</h2>
    <p class="nota">Reemplaza TODO lo que hay ahora por el contenido de la copia. Haz antes una copia de lo actual si dudas.</p>
    <label>Archivo de copia<input id="c-archivo" type="file" accept=".json,application/json"></label>
    <label>…o pega aquí el contenido de la copia<textarea id="c-texto" rows="4" placeholder='{"app":"cafeteria-admin", …}'></textarea></label>
    <button class="peligro" id="c-restaurar">Restaurar copia</button>`;
  $('#c-volver').onclick = volverAMas;

  const generar = async () => {
    const copia = await DB.exportarTodo();
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return { txt: JSON.stringify(copia), nombre: `copia-cafeteria-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json` };
  };

  $('#c-bajar').onclick = async () => {
    try {
      const { txt, nombre } = await generar();
      const url = URL.createObjectURL(new Blob([txt], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = nombre;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      await DB.marcarCopia();
      aviso('Copia guardada: ' + nombre);
      await recargar();
    } catch (e) {
      aviso('No se pudo guardar la copia: ' + (e.message || e), true);
    }
  };

  const enviar = $('#c-enviar');
  if (enviar) enviar.onclick = async () => {
    try {
      const { txt, nombre } = await generar();
      await navigator.share({ files: [new File([txt], nombre, { type: 'application/json' })], title: 'Copia de seguridad de la cafetería' });
      await DB.marcarCopia();
      aviso('Copia enviada');
      await recargar();
    } catch (e) {
      if (e && e.name === 'AbortError') return; // el usuario canceló
      aviso('No se pudo enviar: ' + (e.message || e) + '. Usa “Guardar copia en el dispositivo”.', true);
    }
  };

  $('#c-restaurar').onclick = async () => {
    let txt = $('#c-texto').value.trim();
    const f = $('#c-archivo').files[0];
    try {
      if (f) txt = await new Promise((ok, mal) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => mal(r.error); r.readAsText(f); });
      if (!txt) return aviso('Elige el archivo de la copia o pega su contenido.', true);
      let copia;
      try { copia = JSON.parse(txt); } catch (e) { return aviso('Ese contenido no es una copia válida (no se pudo leer).', true); }
      if (!confirm('Esto REEMPLAZA todo lo que hay ahora en la app por el contenido de la copia. ¿Seguro que quieres restaurar?')) return;
      await DB.restaurarTodo(copia);
      estado.sub = '';
      aviso('Copia restaurada');
      await recargar();
    } catch (e) {
      aviso(e.message || 'No se pudo restaurar.', true);
    }
  };
}

/* ---------- bloqueo y contraseña ---------- */

function mostrarBloqueo(html) {
  const b = $('#bloqueo');
  b.innerHTML = `<div class="bloqueo-caja">${html}</div>`;
  b.hidden = false;
  document.body.style.overflow = 'hidden';
  b.scrollTop = 0;
}
function ocultarBloqueo() {
  const b = $('#bloqueo');
  b.hidden = true;
  b.innerHTML = '';
  document.body.style.overflow = '';
}

function pantallaInicial() {
  mostrarBloqueo(`
    <h2>☕ ${esc(estado.establecimiento)}</h2>
    <p>Antes de empezar, protege la app con una contraseña. Solo la sabrás tú.</p>
    <form id="b-form">
      <label>Nombre del establecimiento<input id="b-nom" value="${esc(estado.establecimiento)}" maxlength="60" autocomplete="off"></label>
      <label>Contraseña (mínimo ${Seg.MIN} caracteres)<input id="b-p1" type="password" autocomplete="new-password"></label>
      <label>Repite la contraseña<input id="b-p2" type="password" autocomplete="new-password"></label>
      <p class="nota" id="b-msg"></p>
      <button class="primario grande" id="b-ok" type="submit">Continuar</button>
    </form>`);
  $('#b-form').onsubmit = async ev => {
    ev.preventDefault();
    const msg = t => { $('#b-msg').textContent = t; };
    const p1 = $('#b-p1').value, p2 = $('#b-p2').value;
    if (p1.length < Seg.MIN) return msg(`La contraseña debe tener al menos ${Seg.MIN} caracteres.`);
    if (p1 !== p2) return msg('Las dos contraseñas no coinciden.');
    try {
      const nom = $('#b-nom').value.trim();
      if (nom && nom !== estado.establecimiento) { await DB.guardarEstablecimiento(nom); await leerEstablecimiento(); }
      const codigo = await Seg.crear(p1);
      pantallaCodigoRecuperacion(codigo, desbloquear);
    } catch (e) { msg(e.message || 'No se pudo guardar.'); }
  };
}

/* Se muestra UNA vez. Hay que confirmar que se anotó. */
function pantallaCodigoRecuperacion(codigo, alTerminar) {
  mostrarBloqueo(`
    <h2>Tu código de recuperación</h2>
    <p>Si algún día olvidas la contraseña, <b>este código es la única forma de volver a entrar</b>. No hay correo ni servidor que lo recupere. Anótalo en papel y guárdalo en un lugar seguro, aparte de la tablet.</p>
    <div class="codigo-rec" id="b-codigo">${esc(codigo)}</div>
    <button class="sec" id="b-copiar" type="button">Copiar</button>
    <label class="casilla"><input type="checkbox" id="b-anote"> Ya lo anoté en un lugar seguro</label>
    <button class="primario grande" id="b-seguir" disabled>Continuar</button>`);
  $('#b-anote').onchange = () => { $('#b-seguir').disabled = !$('#b-anote').checked; };
  $('#b-copiar').onclick = async () => {
    try { await navigator.clipboard.writeText(codigo); aviso('Copiado'); } catch (e) { aviso('No se pudo copiar: anótalo a mano.', true); }
  };
  $('#b-seguir').onclick = () => {
    $('#b-codigo').textContent = '';
    alTerminar();
  };
}

function pantallaBloqueo() {
  mostrarBloqueo(`
    <h2>☕ ${esc(estado.establecimiento)}</h2>
    <form id="b-form">
      <label>Contraseña<input id="b-pass" type="password" autocomplete="current-password"></label>
      <p class="nota" id="b-msg"></p>
      <button class="primario grande" id="b-ok" type="submit">Entrar</button>
    </form>
    <button class="enlace" id="b-olvide" type="button">Olvidé mi contraseña</button>`);
  $('#b-form').onsubmit = async ev => {
    ev.preventDefault();
    const v = $('#b-pass').value;
    try {
      const r = await Seg.verificar(v);
      if (r.ok) return desbloquear();
      $('#b-pass').value = '';
      $('#b-msg').textContent = textoFallo(r);
    } catch (e) { $('#b-msg').textContent = e.message || 'No se pudo comprobar.'; }
  };
  $('#b-olvide').onclick = pantallaRecuperar;
  setTimeout(() => { const i = $('#b-pass'); if (i) i.focus(); }, 50);
}

function pantallaRecuperar() {
  mostrarBloqueo(`
    <h2>Recuperar acceso</h2>
    <p>Escribe el código de recuperación que anotaste y elige una contraseña nueva. Después recibirás otro código de recuperación.</p>
    <form id="b-form">
      <label>Código de recuperación<input id="b-cod" autocomplete="off" autocapitalize="characters" placeholder="XXXX-XXXX-XXXX-XXXX"></label>
      <label>Contraseña nueva (mínimo ${Seg.MIN} caracteres)<input id="b-p1" type="password" autocomplete="new-password"></label>
      <label>Repite la contraseña nueva<input id="b-p2" type="password" autocomplete="new-password"></label>
      <p class="nota" id="b-msg"></p>
      <button class="primario grande" id="b-ok" type="submit">Restablecer</button>
    </form>
    <button class="enlace" id="b-atras" type="button">Volver</button>`);
  $('#b-atras').onclick = pantallaBloqueo;
  $('#b-form').onsubmit = async ev => {
    ev.preventDefault();
    const msg = t => { $('#b-msg').textContent = t; };
    const p1 = $('#b-p1').value;
    if (p1.length < Seg.MIN) return msg(`La contraseña debe tener al menos ${Seg.MIN} caracteres.`);
    if (p1 !== $('#b-p2').value) return msg('Las dos contraseñas no coinciden.');
    try {
      const r = await Seg.recuperar($('#b-cod').value, p1);
      if (!r.ok) {
        return msg(r.espera
          ? textoFallo(r)
          : `Código incorrecto. Te quedan ${r.restan} intento${r.restan === 1 ? '' : 's'} antes de una espera.`);
      }
      pantallaCodigoRecuperacion(r.codigo, desbloquear);
    } catch (e) { msg(e.message || 'No se pudo restablecer.'); }
  };
}

async function desbloquear() {
  estado.desbloqueada = true;
  ocultarBloqueo();
  await recargar();
}

function bloquear() {
  estado.desbloqueada = false;
  cerrarPanel();
  $('#vista').innerHTML = '';
  $('#menu').innerHTML = '';
  $('#banner').hidden = true;
  pantallaBloqueo();
}

/* Se bloquea sola si la app estuvo oculta más de 5 minutos. */
const AUTOBLOQUEO_MS = 5 * 60 * 1000;
let _ocultaDesde = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { _ocultaDesde = Date.now(); return; }
  const fuera = _ocultaDesde ? Date.now() - _ocultaDesde : 0;
  _ocultaDesde = 0;
  if (estado.desbloqueada && fuera > AUTOBLOQUEO_MS) bloquear();
});

/* ---------- arranque ---------- */

async function leerEstablecimiento() {
  estado.establecimiento = await DB.leerConfig('establecimiento', 'Cafetería');
  pintarTitulo();
}

(async () => {
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* no pasa nada */ }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  $('#banner').onclick = verPendientes;
  $('#btn-bloquear').onclick = bloquear;
  try {
    await leerEstablecimiento();
    if (!Seg.disponible()) {
      mostrarBloqueo(`<h2>No se puede proteger con contraseña</h2><p>Esta forma de abrir la app no permite el cifrado necesario. Ábrela desde su dirección https (la de siempre).</p>`);
      return;
    }
    if (await Seg.configurada()) pantallaBloqueo(); else pantallaInicial();
  } catch (e) {
    mostrarBloqueo(`<h2>Error</h2><p>No se pudo abrir la base de datos: ${esc(e.message || e)}</p>`);
  }
})();
