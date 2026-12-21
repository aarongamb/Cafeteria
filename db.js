/* db.js — Base de datos local de la cafetería (IndexedDB).
   Todo se guarda en el propio dispositivo; no necesita internet.

   Conceptos:
   - producto: nombre, categoría y presentaciones (Unidad, Caja, Lote…) con su precio de venta.
   - lote: cada entrada de almacén con su costo. Guarda cuántas unidades quedan en almacén y en cafetería.
     Al enviar a cafetería se descuenta del lote más viejo primero (FIFO).
   - pendientes: cambios que los dependientes todavía no tienen (precios, productos nuevos, envíos).
   - Todo el dinero se guarda en centavos (enteros) para evitar errores de decimales.
*/

const DB = (() => {
  const NOMBRE = 'cafeteria';
  const VERSION = 1;
  let _db = null;

  function abrir() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(NOMBRE, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('productos', { keyPath: 'id' });
        const lotes = db.createObjectStore('lotes', { keyPath: 'id' });
        lotes.createIndex('porProducto', 'productoId');
        db.createObjectStore('pendientes', { keyPath: 'id' });
        db.createObjectStore('config', { keyPath: 'clave' });
      };
      req.onsuccess = () => { _db = req.result; resolve(_db); };
      req.onerror = () => reject(req.error);
    });
  }

  const pedir = req => new Promise((ok, mal) => {
    req.onsuccess = () => ok(req.result);
    req.onerror = () => mal(req.error);
  });

  const terminar = tx => new Promise((ok, mal) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => mal(tx.error);
    tx.onabort = () => mal(tx.error || new Error('Operación cancelada'));
  });

  const nuevoId = () => (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

  const din = c => (c / 100).toFixed(2);

  async function todos(nombre) {
    const db = await abrir();
    return pedir(db.transaction(nombre).objectStore(nombre).getAll());
  }
  const listarProductos = () => todos('productos');
  const listarLotes = () => todos('lotes');
  const listarPendientes = () => todos('pendientes');

  async function leerConfig(clave, porDefecto) {
    const db = await abrir();
    const r = await pedir(db.transaction('config').objectStore('config').get(clave));
    return r ? r.valor : porDefecto;
  }

  const firmaPrecios = p => JSON.stringify(p.presentaciones.map(x => [x.nombre, x.unidades, x.precioVenta]));

  function detallePrecio(previo, nuevo) {
    const partes = [];
    for (const x of nuevo.presentaciones) {
      const antes = previo.presentaciones.find(y => y.nombre === x.nombre);
      if (!antes) partes.push(`${x.nombre} nueva (${din(x.precioVenta)})`);
      else if (antes.precioVenta !== x.precioVenta) partes.push(`${x.nombre} ${din(antes.precioVenta)} → ${din(x.precioVenta)}`);
      else if (antes.unidades !== x.unidades) partes.push(`${x.nombre} ahora trae ${x.unidades} u`);
    }
    for (const y of previo.presentaciones) {
      if (!nuevo.presentaciones.some(x => x.nombre === y.nombre)) partes.push(`${y.nombre} eliminada`);
    }
    return `Precio/presentación cambiado — ${nuevo.nombre}: ${partes.join('; ')}`;
  }

  /* Guarda un producto nuevo o editado. Si cambia algo que los dependientes
     necesitan (producto nuevo, precio, nombre, archivado) sube la versión del
     catálogo y deja el cambio anotado como pendiente de sincronizar. */
  async function guardarProducto(p) {
    const db = await abrir();
    const tx = db.transaction(['productos', 'pendientes', 'config'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const prods = tx.objectStore('productos');
    const pend = tx.objectStore('pendientes');
    const cfg = tx.objectStore('config');

    const previo = await pedir(prods.get(p.id));
    const avisos = [];
    if (!previo) {
      avisos.push(['producto_nuevo', `Producto nuevo: ${p.nombre}`]);
    } else {
      if (firmaPrecios(previo) !== firmaPrecios(p)) avisos.push(['precio', detallePrecio(previo, p)]);
      if (previo.nombre !== p.nombre || previo.categoria !== p.categoria) {
        avisos.push(['producto_editado', `Producto editado: ${previo.nombre}${previo.nombre !== p.nombre ? ' → ' + p.nombre : ''}`]);
      }
      if (previo.activo !== false && p.activo === false) avisos.push(['producto_archivado', `Producto archivado: ${p.nombre}`]);
      if (previo.activo === false && p.activo !== false) avisos.push(['producto_reactivado', `Producto reactivado: ${p.nombre}`]);
    }

    prods.put(p);
    if (avisos.length) {
      const reg = await pedir(cfg.get('versionCatalogo'));
      cfg.put({ clave: 'versionCatalogo', valor: (reg ? reg.valor : 0) + 1 });
      for (const [tipo, texto] of avisos) pend.put({ id: nuevoId(), tipo, texto, fecha: Date.now() });
    }
    await fin;
    return p;
  }

  /* Entrada de mercancía al almacén: crea un lote con su costo.
     No se anota como pendiente: los dependientes solo se enteran cuando se envía a cafetería. */
  async function registrarEntrada({ producto, presentacion, cantidad, precioCompra }) {
    const unidades = cantidad * presentacion.unidades;
    const lote = {
      id: nuevoId(),
      productoId: producto.id,
      fecha: Date.now(),
      presentacion: presentacion.nombre,
      cantidad,
      unidades,
      almacen: unidades,
      cafeteria: 0,
      costoTotal: Math.round(cantidad * precioCompra)
    };
    const db = await abrir();
    const tx = db.transaction(['lotes'], 'readwrite');
    const fin = terminar(tx);
    tx.objectStore('lotes').put(lote);
    await fin;
    return lote;
  }

  /* Pasa mercancía del almacén a la cafetería, tomando primero del lote más viejo (FIFO). */
  async function enviarACafeteria({ producto, presentacion, cantidad }) {
    const unidades = cantidad * presentacion.unidades;
    const db = await abrir();
    const tx = db.transaction(['lotes', 'pendientes'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const lotes = tx.objectStore('lotes');

    const delProducto = await pedir(lotes.index('porProducto').getAll(producto.id));
    delProducto.sort((a, b) => a.fecha - b.fecha);
    const disponible = delProducto.reduce((s, l) => s + l.almacen, 0);
    if (disponible < unidades) {
      tx.abort();
      throw new Error(`En almacén solo hay ${disponible} unidades de ${producto.nombre}.`);
    }

    let faltan = unidades;
    for (const l of delProducto) {
      if (faltan <= 0) break;
      const toma = Math.min(l.almacen, faltan);
      if (toma > 0) {
        l.almacen -= toma;
        l.cafeteria += toma;
        faltan -= toma;
        lotes.put(l);
      }
    }
    tx.objectStore('pendientes').put({
      id: nuevoId(),
      tipo: 'envio',
      texto: `Enviado a cafetería: ${cantidad} ${presentacion.nombre} de ${producto.nombre} (${unidades} u)`,
      fecha: Date.now()
    });
    await fin;
  }

  return { nuevoId, listarProductos, listarLotes, listarPendientes, leerConfig, guardarProducto, registrarEntrada, enviarACafeteria };
})();
