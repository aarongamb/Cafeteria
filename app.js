/* app.js — Pantallas del administrador (paso 1):
   Catálogo de productos, Entrada al almacén y Envío a cafetería. */

const CATEGORIAS = ['Bebidas', 'Comestibles', 'Cigarros y tabacos', 'Higiene', 'Cocina', 'Otros'];

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = t => String(t == null ? '' : t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const din = c => (c / 100).toFixed(2);
const aCentavos = t => /^\d+([.,]\d{1,2})?$/.test(String(t).trim()) ? Math.round(parseFloat(String(t).trim().replace(',', '.')) * 100) : null;
const aEntero = t => /^\d+$/.test(String(t).trim()) && Number(t) > 0 ? Number(t) : null;

const estado = {
  productos: [], lotes: [], pendientes: [], version: 0,
  pestana: 'catalogo', busqueda: '', categoria: 'Todas'
};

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
  $$('#menu button').forEach(b => b.classList.toggle('activa', b.dataset.p === estado.pestana));
  if (estado.pestana === 'catalogo') vistaCatalogo();
  else vistaMovimiento(estado.pestana);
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
    <p class="nota">Versión actual del catálogo: ${estado.version}. Estos cambios todavía no están en la tablet de los dependientes. (El botón para generar el archivo llega en el paso 4.)</p>
    <ul class="lista-simple">${items.map(i => `<li>${esc(i.texto)}<small>${esc(new Date(i.fecha).toLocaleString('es'))}</small></li>`).join('')}</ul>
    <div class="acciones"><button class="sec" id="p-cerrar">Cerrar</button></div>`);
  $('#p-cerrar').onclick = cerrarPanel;
}

/* ---------- catálogo ---------- */

function vistaCatalogo() {
  $('#vista').innerHTML = `
    <div class="barra">
      <input id="buscar" type="search" placeholder="Buscar producto…" value="${esc(estado.busqueda)}" autocomplete="off">
      <button class="primario" id="nuevo">+ Producto</button>
    </div>
    <div class="chips">${['Todas', ...CATEGORIAS].map(c => `<button class="chip${c === estado.categoria ? ' on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div id="lista"></div>`;
  $('#buscar').oninput = e => { estado.busqueda = e.target.value; pintarLista(); };
  $('#nuevo').onclick = () => formProducto();
  $$('.chip').forEach(b => { b.onclick = () => { estado.categoria = b.dataset.c; vistaCatalogo(); }; });
  pintarLista();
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
      : 'Aún no hay productos. Toca “+ Producto” para crear el primero.'}</p>`;
    return;
  }
  cont.innerHTML = lista.map(p => {
    const s = st[p.id] || { almacen: 0, cafeteria: 0 };
    const precios = p.presentaciones.map(x => `${esc(x.nombre)}${x.unidades > 1 ? ` (${x.unidades})` : ''} <b>${din(x.precioVenta)}</b>`).join(' · ');
    return `<div class="tarjeta" data-id="${esc(p.id)}">
      <div class="fila"><b>${esc(p.nombre)}</b><span class="etiqueta">${esc(p.categoria)}</span></div>
      <div class="precios">${precios}</div>
      <div class="stock">Almacén: ${s.almacen} u · Cafetería: ${s.cafeteria} u</div>
    </div>`;
  }).join('');
  $$('.tarjeta', cont).forEach(t => { t.onclick = () => formProducto(t.dataset.id); });
}

function formProducto(id) {
  const existente = id ? estado.productos.find(p => p.id === id) : null;
  let nombre = existente ? existente.nombre : '';
  let categoria = existente ? existente.categoria : (CATEGORIAS.includes(estado.categoria) ? estado.categoria : 'Bebidas');
  let filas = existente
    ? existente.presentaciones.map(x => ({ nombre: x.nombre, unidades: String(x.unidades), precio: din(x.precioVenta) }))
    : [{ nombre: 'Unidad', unidades: '1', precio: '' }];

  const leer = () => {
    nombre = $('#f-nombre').value;
    categoria = $('#f-cat').value;
    filas = $$('.pres[data-i]').map((el, i) => ({
      nombre: i === 0 ? 'Unidad' : $('.pn', el).value,
      unidades: i === 0 ? '1' : $('.pu', el).value,
      precio: $('.pp', el).value
    }));
  };

  const dibujar = () => {
    abrirPanel(`
      <h2>${existente ? 'Editar producto' : 'Nuevo producto'}</h2>
      <label>Nombre<input id="f-nombre" value="${esc(nombre)}" placeholder="Ej: Cerveza Cristal" autocomplete="off"></label>
      <label>Categoría<select id="f-cat">${CATEGORIAS.map(c => `<option${c === categoria ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <div class="pres cab"><span>Presentación</span><span>Unidades</span><span>Precio venta</span><span></span></div>
      ${filas.map((f, i) => `
        <div class="pres" data-i="${i}">
          <input class="pn" value="${esc(f.nombre)}" placeholder="Caja, Lote…" ${i === 0 ? 'disabled' : ''}>
          <input class="pu" value="${esc(f.unidades)}" inputmode="numeric" placeholder="24" ${i === 0 ? 'disabled' : ''}>
          <input class="pp" value="${esc(f.precio)}" inputmode="decimal" placeholder="0.00">
          ${i === 0 ? '<span></span>' : `<button class="quitar" data-i="${i}" title="Quitar">✕</button>`}
        </div>`).join('')}
      <button class="sec" id="f-mas">+ Agregar presentación (caja, lote…)</button>
      <p class="nota">El precio de venta es por producto: al cambiarlo vale para todo el stock, viejo y nuevo. Cada cambio queda anotado como pendiente de sincronizar.</p>
      <div class="acciones">
        <button class="sec" id="f-cancel">Cancelar</button>
        <button class="primario" id="f-ok">Guardar</button>
      </div>
      ${existente ? '<button class="peligro" id="f-arch">Archivar producto</button>' : ''}`);

    $('#f-mas').onclick = () => { leer(); filas.push({ nombre: '', unidades: '', precio: '' }); dibujar(); };
    $$('.quitar').forEach(b => { b.onclick = () => { leer(); filas.splice(Number(b.dataset.i), 1); dibujar(); }; });
    $('#f-cancel').onclick = cerrarPanel;

    $('#f-ok').onclick = async () => {
      leer();
      const n = nombre.trim();
      if (!n) return aviso('Falta el nombre del producto.', true);
      const repetido = estado.productos.find(x => x.activo !== false && x.id !== id && norm(x.nombre.trim()) === norm(n));
      if (repetido) return aviso('Ya existe un producto con ese nombre.', true);

      const pres = [];
      const usados = new Set();
      for (let i = 0; i < filas.length; i++) {
        const f = filas[i];
        const pn = i === 0 ? 'Unidad' : f.nombre.trim();
        const pu = i === 0 ? 1 : aEntero(f.unidades);
        const pp = aCentavos(f.precio);
        if (!pn) return aviso(`Falta el nombre de la presentación ${i + 1}.`, true);
        if (!pu || (i > 0 && pu < 2)) return aviso(`“${pn}”: las unidades deben ser un número entero de 2 o más.`, true);
        if (!pp) return aviso(`“${pn}”: falta el precio de venta (mayor que 0, con máximo 2 decimales).`, true);
        if (usados.has(norm(pn))) return aviso(`La presentación “${pn}” está repetida.`, true);
        usados.add(norm(pn));
        pres.push({ nombre: pn, unidades: pu, precioVenta: pp });
      }

      const producto = {
        id: existente ? existente.id : DB.nuevoId(),
        nombre: n,
        categoria,
        tipo: 'normal', // reservado: más adelante 'receta' (pizza, café)
        activo: existente ? existente.activo !== false : true,
        presentaciones: pres,
        creado: existente ? existente.creado : Date.now()
      };
      try {
        await DB.guardarProducto(producto);
        cerrarPanel();
        aviso('Producto guardado');
        await recargar();
      } catch (e) {
        aviso('No se pudo guardar: ' + (e.message || e), true);
      }
    };

    const arch = $('#f-arch');
    if (arch) {
      arch.onclick = async () => {
        const s = mapaStock()[id] || { almacen: 0, cafeteria: 0 };
        const adv = s.almacen + s.cafeteria > 0
          ? `Todavía hay ${s.almacen} u en almacén y ${s.cafeteria} u en cafetería. ` : '';
        if (!confirm(`${adv}¿Archivar “${existente.nombre}”? Dejará de aparecer en el catálogo.`)) return;
        try {
          await DB.guardarProducto({ ...existente, activo: false });
          cerrarPanel();
          aviso('Producto archivado');
          await recargar();
        } catch (e) {
          aviso('No se pudo archivar: ' + (e.message || e), true);
        }
      };
    }
  };
  dibujar();
}

/* ---------- entrada al almacén / envío a cafetería ---------- */

function vistaMovimiento(tipo) {
  const esEntrada = tipo === 'entrada';
  const activos = estado.productos.filter(p => p.activo !== false).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const st = mapaStock();
  const titulo = esEntrada ? 'Entrada al almacén' : 'Enviar a cafetería';

  if (!activos.length) {
    $('#vista').innerHTML = `<h2>${titulo}</h2><p class="vacio">Primero crea productos en el Catálogo.</p>`;
    return;
  }

  $('#vista').innerHTML = `
    <h2>${titulo}</h2>
    <label>Buscar producto<input id="m-buscar" type="search" autocomplete="off" placeholder="Escribe parte del nombre"></label>
    <label>Producto<select id="m-prod" size="6"></select></label>
    <label>Presentación<select id="m-pres"></select></label>
    <label>Cantidad<input id="m-cant" inputmode="numeric" placeholder="Ej: 2" autocomplete="off"></label>
    ${esEntrada ? '<label>Precio de compra (por presentación)<input id="m-precio" inputmode="decimal" placeholder="Ej: 24.00" autocomplete="off"></label>' : ''}
    <div id="m-info" class="info"></div>
    <button class="primario grande" id="m-ok">${esEntrada ? 'Registrar entrada' : 'Enviar a cafetería'}</button>`;

  const selProd = $('#m-prod');
  const selPres = $('#m-pres');
  const productoActual = () => activos.find(p => p.id === selProd.value);
  const presActual = () => { const p = productoActual(); return p ? p.presentaciones[Number(selPres.value)] : undefined; };

  const info = () => {
    const p = productoActual();
    const pr = presActual();
    const caja = $('#m-info');
    if (!p || !pr) { caja.textContent = ''; return; }
    const s = st[p.id] || { almacen: 0, cafeteria: 0 };
    const cant = aEntero($('#m-cant').value);
    let t = `En almacén: ${s.almacen} u · En cafetería: ${s.cafeteria} u`;
    if (cant) {
      const u = cant * pr.unidades;
      if (esEntrada) {
        const precio = aCentavos($('#m-precio').value);
        t += `<br>Entran ${u} unidades` + (precio ? ` · costo por unidad ${(precio / pr.unidades / 100).toFixed(2)}` : '');
      } else {
        t += `<br>Se pasan ${u} unidades a cafetería` + (u > s.almacen ? ' — <b class="mal">no alcanza en almacén</b>' : '');
      }
    }
    caja.innerHTML = t;
  };

  const llenarPresentaciones = () => {
    const p = productoActual();
    selPres.innerHTML = p
      ? p.presentaciones.map((x, i) => `<option value="${i}">${esc(x.nombre)}${x.unidades > 1 ? ` (${x.unidades} u)` : ''}</option>`).join('')
      : '';
    if (p && esEntrada) {
      let mayor = 0;
      p.presentaciones.forEach((x, i) => { if (x.unidades > p.presentaciones[mayor].unidades) mayor = i; });
      selPres.selectedIndex = mayor;
    }
    info();
  };

  const llenarProductos = () => {
    const q = norm($('#m-buscar').value);
    const previo = selProd.value;
    const lista = activos.filter(p => norm(p.nombre).includes(q));
    selProd.innerHTML = lista.map(p => `<option value="${esc(p.id)}">${esc(p.nombre)}</option>`).join('');
    if (lista.some(p => p.id === previo)) selProd.value = previo;
    else if (lista.length) selProd.selectedIndex = 0;
    llenarPresentaciones();
  };

  $('#m-buscar').oninput = llenarProductos;
  selProd.onchange = llenarPresentaciones;
  selPres.onchange = info;
  $('#m-cant').oninput = info;
  if (esEntrada) $('#m-precio').oninput = info;
  llenarProductos();

  $('#m-ok').onclick = async () => {
    const p = productoActual();
    const pr = presActual();
    if (!p || !pr) return aviso('Elige un producto.', true);
    const cant = aEntero($('#m-cant').value);
    if (!cant) return aviso('La cantidad debe ser un número entero mayor que 0.', true);
    const boton = $('#m-ok');
    boton.disabled = true;
    try {
      if (esEntrada) {
        const precio = aCentavos($('#m-precio').value);
        if (!precio) { boton.disabled = false; return aviso('Falta el precio de compra.', true); }
        await DB.registrarEntrada({ producto: p, presentacion: pr, cantidad: cant, precioCompra: precio });
        aviso(`Entrada registrada: ${cant} ${pr.nombre} de ${p.nombre}`);
      } else {
        await DB.enviarACafeteria({ producto: p, presentacion: pr, cantidad: cant });
        aviso(`Enviado a cafetería: ${cant} ${pr.nombre} de ${p.nombre}`);
      }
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
  $$('#menu button').forEach(b => {
    b.onclick = () => { estado.pestana = b.dataset.p; pintar(); window.scrollTo(0, 0); };
  });
  $('#banner').onclick = verPendientes;
  try {
    await recargar();
  } catch (e) {
    $('#vista').innerHTML = `<p class="vacio">No se pudo abrir la base de datos: ${esc(e.message || e)}</p>`;
  }
})();
