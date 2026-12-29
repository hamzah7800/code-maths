self.importScripts('https://cdn.jsdelivr.net/pyodide/v0.25.1/full/pyodide.js');

let pyodide = null;

self.onmessage = async (event) => {
  const data = event.data || {};
  if (data.type === 'load') {
    try {
      pyodide = await loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.25.1/full/' });
      self.postMessage({ type: 'loaded' });
    } catch (error) {
      self.postMessage({ type: 'error', error: String(error && error.message ? error.message : error) });
    }
    return;
  }
  if (data.type === 'run') {
    if (!pyodide) {
      self.postMessage({ type: 'error', id: data.id, error: 'Python is not loaded yet.' });
      return;
    }
    try {
      const result = await pyodide.runPythonAsync(data.code);
      self.postMessage({ type: 'result', id: data.id, result: result == null ? '' : String(result) });
    } catch (error) {
      self.postMessage({ type: 'error', id: data.id, error: String(error && error.message ? error.message : error) });
    }
  }
};
