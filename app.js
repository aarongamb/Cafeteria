/* app.js — Pantallas del administrador:
   Inventario (solo para ver), Entrada al almacén y Salida a cafetería. */

const CATEGORIAS = ['Bebidas', 'Comestibles', 'Cigarros y tabacos', 'Higiene', 'Cocina', 'Otros'];
const TIPOS = ['Unidad', 'Caja', 'Lote'];
const MENU = [['inventario', 'Inventario'], ['entrada', 'Entrada al almacén'], ['salida', 'Salida a cafetería']];

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = t => String(t == null ? '' : t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
const din = c => (c / 100).toFixed(2);
/* precio por unidad: hasta 3 decimales (ej: 1.25, 8.333) para no esconder fracciones */
const dinU = c => { const s = (c / 100).toFixed(3); return s.endsWith('0') ? s.slice(0, -1) : s; };
const aCentavos = t => /^\d+([.,]\d{1,2})?$/.test(String(t).trim()) ? Math.round(parseFloat(String(t).trim().replace(',', '.')) * 100) : null;
const aEntero = t => /^\d+$/.test(String(t).trim()) && Number(t) > 0 ? Number(t) : null;

const estado = {
  productos: [], lotes: [], pendientes: [], version: 0,
  pestana: 'inventario', busqueda: '', categoria: 'Todas'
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
  const [productos, lotes, pendientes, version] = await Promise.all([
    DB.listarProductos(), DB.listarLotes(), DB.listarPendientes(), DB.leerConfig('versionCatalogo', 0)
  ]);
  Object.assign(estado, { productos, lotes, pendientes, version });
  pintar();
}

function pintar() {
  pintarBanner();
  pintarMenu();
  if (estado.pestana === 'inventario') vistaInventario();
  else if (estado.pestana === 'entrada') vistaEntrada();
  else vistaSalida();
}

function pintarMenu() {
  $('#menu').innerHTML = MENU.map(([p, t]) => `<button data-p="${p}" class="${p === estado.pestana ? 'activa' : ''}">${t}</button>`).join('');
  $$('#menu button').forEach(b => {
    b.onclick = () => { estado.pestana = b.dataset.p; pintar(); window.scrollTo(0, 0); };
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
    <ul class="lista-simple">${items.map(i => `<li>${esc(i.texto)}<small>${esc(new Date(i.fecha).toLocaleString('es'))}</small></li>`).join('')}</ul>
    <div class="acciones"><button class="sec" id="p-cerrar">Cerrar</button></div>`);
  $('#p-cerrar').onclick = cerrarPanel;
}

/* ---------- inventario (solo para ver) ---------- */

function vistaInventario() {
  const st = mapaStock();
  const activos = estado.productos.filter(p => p.activo !== false);
  const totalAlm = activos.reduce((s, p) => s + (st[p.id] ? st[p.id].almacen : 0), 0);
  $('#vista').innerHTML = `
    <h2>Inventario</h2>
    <p class="nota">${activos.length} producto${activos.length === 1 ? '' : 's'} · ${totalAlm} unidades en almacén. Para agregar mercancía ve a “Entrada al almacén”.</p>
    <div class="barra"><input id="buscar" type="search" placeholder="Buscar producto…" value="${esc(estado.busqueda)}" autocomplete="off"></div>
    <div class="chips">${['Todas', ...CATEGORIAS].map(c => `<button class="chip${c === estado.categoria ? ' on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div id="lista"></div>`;
  $('#buscar').oninput = e => { estado.busqueda = e.target.value; pintarLista(); };
  $$('.chip').forEach(b => { b.onclick = () => { estado.categoria = b.dataset.c; vistaInventario(); }; });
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
      && (estado.categoria === 'Todas' || p.categoria === estado.categoria)
      && norm(p.nombre).includes(q))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const cont = $('#lista');
  if (!lista.length) {
    cont.innerHTML = `<p class="vacio">${estado.productos.some(p => p.activo !== false)
      ? 'No hay productos con ese filtro.'
      : 'Aún no hay productos. Ve a “Entrada al almacén” para registrar el primero.'}</p>`;
    return;
  }
  cont.innerHTML = lista.map(p => {
    const s = st[p.id] || { almacen: 0, cafeteria: 0 };
    const precios = textoPrecios(p) || 'Sin precio de venta todavía';
    return `<div class="tarjeta" data-id="${esc(p.id)}">
      <div class="fila"><b>${esc(p.nombre)}</b><span class="etiqueta">${esc(p.categoria)}</span></div>
      <div class="precios"><b>En almacén: ${s.almacen} u</b> · En cafetería: ${s.cafeteria} u</div>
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
    <p class="nota">Precios de venta: ${textoPrecios(p) || 'sin precio todavía (se fija al enviar a cafetería)'}</p>
    <h2 style="font-size:16px">Entradas (lotes)</h2>
    ${lotes.length ? `<ul class="lista-simple">${lotes.map(l => {
      const por = l.unidadesPor || (l.cantidad ? l.unidades / l.cantidad : 1);
      return `<li>${esc(new Date(l.fecha).toLocaleDateString('es'))} · ${l.cantidad} × ${esc(l.presentacion)}${por > 1 ? ` de ${por} u` : ''} · costo por unidad <b>${dinU(l.costoTotal / l.unidades)}</b>
        <small>Pagado ${din(l.costoTotal)} · ${l.almacen} u en almacén · ${l.cafeteria} u enviadas a cafetería</small></li>`;
    }).join('')}</ul>` : '<p class="nota">Todavía no hay entradas.</p>'}
    <div class="acciones">
      <button class="sec" id="v-edit">Editar nombre</button>
      <button class="sec" id="v-cerrar">Cerrar</button>
    </div>
    <button class="peligro" id="v-arch">Archivar producto</button>`);
  $('#v-cerrar').onclick = cerrarPanel;
  $('#v-edit').onclick = () => formEditar(id);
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
    <p class="nota">Si cambias el nombre o la categoría, queda anotado como cambio pendiente de sincronizar.</p>
    <div class="acciones">
      <button class="sec" id="x-cancel">Cancelar</button>
      <button class="primario" id="x-ok">Guardar</button>
    </div>`);
  $('#x-cancel').onclick = () => verProducto(id);
  $('#x-ok').onclick = async () => {
    try {
      await DB.editarProducto(id, { nombre: $('#x-nom').value, categoria: $('#x-cat').value });
      cerrarPanel();
      aviso('Cambios guardados');
      await recargar();
    } catch (e) {
      aviso(e.message || 'No se pudo guardar.', true);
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
    <div id="e-info" class="info"></div>
    <button class="primario grande" id="e-ok">Registrar entrada</button>`;

  let ult = '';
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

  ['#e-nom', '#e-tipo', '#e-un', '#e-cant', '#e-precio'].forEach(s => {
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

    const boton = $('#e-ok');
    boton.disabled = true;
    try {
      const r = await DB.registrarEntrada({
        nombre, categoria: $('#e-cat').value, tipo, unidadesPor: por, cantidad: cant, precioCompra: precio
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
      t += `<br>Cada unidad sale a <b>${dinU(precio / por)}</b>` + (cant ? ` · total ${din(Math.round(cant * precio))}` : '');
      const pr = p.presentaciones.find(x => x.nombre === tipo);
      if (pr && pr.precioVenta != null && pr.precioVenta !== precio) {
        t += `<br><b>Cambia el precio de venta:</b> ${din(pr.precioVenta)} → ${din(precio)}`;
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

/* ---------- arranque ---------- */

(async () => {
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* no pasa nada */ }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  $('#banner').onclick = verPendientes;
  try {
    await recargar();
  } catch (e) {
    $('#vista').innerHTML = `<p class="vacio">No se pudo abrir la base de datos: ${esc(e.message || e)}</p>`;
  }
})();
