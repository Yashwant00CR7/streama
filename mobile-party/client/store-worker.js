// Keeps received movie pieces in the browser's private storage, off the main thread.
// The file is the movie followed by one byte per piece, set once that piece is safely written,
// so a reloaded page knows exactly what it already has.
let handle;
let size;

// After a reload, the old page can hold the file for a moment longer.
async function lock(file) {
  for (let tries = 0; ; tries++) {
    try { return await file.createSyncAccessHandle(); } catch (err) {
      if (tries >= 20) throw err;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

self.onmessage = async ({ data: { id, op, at, bytes, length, ...data } }) => {
  try {
    if (op === 'open') {
      const root = await navigator.storage.getDirectory();
      handle = await lock(await root.getFileHandle(data.name, { create: true }));
      size = data.size;
      const marks = new Uint8Array(data.total);
      if (handle.getSize() === size + data.total) handle.read(marks, { at: size });
      else {
        handle.truncate(0);
        handle.truncate(size + data.total);
      }
      self.postMessage({ id, bytes: marks.buffer }, [marks.buffer]);
    } else if (op === 'write') {
      const wrote = handle.write(new Uint8Array(bytes), { at });
      if (wrote !== bytes.byteLength) throw new Error('Storage is full');
      handle.write(new Uint8Array([1]), { at: size + data.index });
      self.postMessage({ id });
    } else if (op === 'read') {
      const out = new Uint8Array(length);
      if (handle.read(out, { at }) !== length) throw new Error('Short read');
      self.postMessage({ id, bytes: out.buffer }, [out.buffer]);
    } else if (op === 'close') {
      if (!data.keep) handle?.truncate(0);
      handle?.close();
      handle = null;
      self.postMessage({ id });
    }
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
