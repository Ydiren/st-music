const DATABASE = 'st-music-catalog';
let connection;

function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('catalog');
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = undefined; };
        resolve(db);
      };
      request.onerror = () => { connection = undefined; reject(request.error); };
      request.onblocked = () => { connection = undefined; reject(new Error('Close other ST Music tabs to open the catalog.')); };
    });
  }
  return connection;
}

export async function loadCatalog() {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('catalog', 'readonly');
    const request = transaction.objectStore('catalog').get('library');
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error || new Error('Catalog read aborted.'));
  });
}

export async function saveCatalog(catalog) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('catalog', 'readwrite');
    transaction.objectStore('catalog').put(catalog, 'library');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error('Catalog save aborted.'));
  });
}

export async function savedDirectories() {
  const catalog = await loadCatalog();
  return (catalog?.roots || []).flatMap(root => root.directory ? [root.directory] : []);
}
