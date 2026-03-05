// YouTube Auto Subtitles - Background Script with Vosk and Bergamot
console.log('YouTube Auto Subtitles: Background script starting...');

// Primary model/recognizer (for speech recognition)
let model = null;
let recognizer = null;
let modelLanguage = null;

// Second language is for translation, not recognition
let secondLanguage = null;

// Bergamot translation engine
let bergamotEngine = null;
let bergamotWorker = null;
let translationModel = null;
let translationModelPair = null; // e.g., "en-es"
let translationModelLoading = false;

let modelLoading = false;
let loadingSlot = 0;
let activeTabId = null;
let db = null;
let currentProgress = 0;
let currentProgressText = '';

const DB_NAME = 'YASModelCache';
const DB_VERSION = 2;
const VOSK_STORE = 'vosk_models';
const BERGAMOT_STORE = 'bergamot_models';

// Initialize IndexedDB for model caching
function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => {
      console.error('Background: Failed to open IndexedDB:', request.error);
      reject(request.error);
    };

    request.onsuccess = () => {
      db = request.result;
      console.log('Background: IndexedDB initialized');
      resolve(db);
    };

    request.onupgradeneeded = (event) => {
      const database = event.target.result;
      // Vosk speech recognition models
      if (!database.objectStoreNames.contains(VOSK_STORE)) {
        database.createObjectStore(VOSK_STORE, { keyPath: 'language' });
        console.log('Background: Created Vosk model store');
      }
      // Bergamot translation models
      if (!database.objectStoreNames.contains(BERGAMOT_STORE)) {
        database.createObjectStore(BERGAMOT_STORE, { keyPath: 'pair' });
        console.log('Background: Created Bergamot model store');
      }
      // Migration: copy from old store if exists
      if (database.objectStoreNames.contains('models')) {
        // Old store exists, but we can't migrate in onupgradeneeded easily
        // Just delete it and let users re-download
        database.deleteObjectStore('models');
      }
    };
  });
}

// Get cached Vosk model from IndexedDB
function getCachedModel(langCode) {
  return new Promise((resolve, reject) => {
    if (!db) {
      resolve(null);
      return;
    }

    const transaction = db.transaction([VOSK_STORE], 'readonly');
    const store = transaction.objectStore(VOSK_STORE);
    const request = store.get(langCode);

    request.onsuccess = () => {
      if (request.result) {
        console.log('Background: Found cached Vosk model for', langCode);
        resolve(request.result.data);
      } else {
        resolve(null);
      }
    };

    request.onerror = () => {
      console.error('Background: Error reading Vosk cache:', request.error);
      resolve(null);
    };
  });
}

// Save Vosk model to IndexedDB
function cacheModel(langCode, data) {
  return new Promise((resolve, reject) => {
    if (!db) {
      resolve(false);
      return;
    }

    const transaction = db.transaction([VOSK_STORE], 'readwrite');
    const store = transaction.objectStore(VOSK_STORE);
    const request = store.put({ language: langCode, data: data, timestamp: Date.now() });

    request.onsuccess = () => {
      console.log('Background: Cached Vosk model for', langCode);
      resolve(true);
    };

    request.onerror = () => {
      console.error('Background: Error caching Vosk model:', request.error);
      resolve(false);
    };
  });
}

// Check if Vosk model is cached
function isModelCached(langCode) {
  return new Promise((resolve) => {
    if (!db) {
      resolve(false);
      return;
    }

    const transaction = db.transaction([VOSK_STORE], 'readonly');
    const store = transaction.objectStore(VOSK_STORE);
    const request = store.get(langCode);

    request.onsuccess = () => resolve(!!request.result);
    request.onerror = () => resolve(false);
  });
}

// Get all cached Vosk model languages
function getCachedLanguages() {
  return new Promise((resolve) => {
    if (!db) {
      resolve([]);
      return;
    }

    const transaction = db.transaction([VOSK_STORE], 'readonly');
    const store = transaction.objectStore(VOSK_STORE);
    const request = store.getAllKeys();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => resolve([]);
  });
}

// Clear cached Vosk model
function clearCachedModel(langCode) {
  return new Promise((resolve) => {
    if (!db) {
      resolve(false);
      return;
    }

    const transaction = db.transaction([VOSK_STORE], 'readwrite');
    const store = transaction.objectStore(VOSK_STORE);
    const request = langCode ? store.delete(langCode) : store.clear();

    request.onsuccess = () => {
      console.log('Background: Cleared Vosk cache', langCode || '(all)');
      resolve(true);
    };
    request.onerror = () => resolve(false);
  });
}

// ==================== Bergamot Translation Model Cache ====================

// Get cached Bergamot translation model
function getCachedTranslationModel(pair) {
  return new Promise((resolve) => {
    if (!db) {
      resolve(null);
      return;
    }

    const transaction = db.transaction([BERGAMOT_STORE], 'readonly');
    const store = transaction.objectStore(BERGAMOT_STORE);
    const request = store.get(pair);

    request.onsuccess = () => {
      if (request.result) {
        console.log('Background: Found cached translation model for', pair);
        resolve(request.result);
      } else {
        resolve(null);
      }
    };

    request.onerror = () => {
      console.error('Background: Error reading Bergamot cache:', request.error);
      resolve(null);
    };
  });
}

// Save Bergamot translation model to IndexedDB
function cacheTranslationModel(pair, modelData, vocabData, lexData) {
  return new Promise((resolve) => {
    if (!db) {
      resolve(false);
      return;
    }

    const transaction = db.transaction([BERGAMOT_STORE], 'readwrite');
    const store = transaction.objectStore(BERGAMOT_STORE);
    const request = store.put({
      pair: pair,
      model: modelData,
      vocab: vocabData,
      lex: lexData,
      timestamp: Date.now()
    });

    request.onsuccess = () => {
      console.log('Background: Cached translation model for', pair);
      resolve(true);
    };

    request.onerror = () => {
      console.error('Background: Error caching translation model:', request.error);
      resolve(false);
    };
  });
}

// Check if translation model is cached
function isTranslationModelCached(pair) {
  return new Promise((resolve) => {
    if (!db) {
      resolve(false);
      return;
    }

    const transaction = db.transaction([BERGAMOT_STORE], 'readonly');
    const store = transaction.objectStore(BERGAMOT_STORE);
    const request = store.get(pair);

    request.onsuccess = () => resolve(!!request.result);
    request.onerror = () => resolve(false);
  });
}

// Get all cached translation model pairs
function getCachedTranslationPairs() {
  return new Promise((resolve) => {
    if (!db) {
      resolve([]);
      return;
    }

    const transaction = db.transaction([BERGAMOT_STORE], 'readonly');
    const store = transaction.objectStore(BERGAMOT_STORE);
    const request = store.getAllKeys();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => resolve([]);
  });
}

// Vosk model URLs
const VOSK_MODELS = {
  'en': { name: 'English', url: 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip', size: '40 MB' },
  'es': { name: 'Spanish', url: 'https://alphacephei.com/vosk/models/vosk-model-small-es-0.42.zip', size: '39 MB' },
  'fr': { name: 'French', url: 'https://alphacephei.com/vosk/models/vosk-model-small-fr-0.22.zip', size: '41 MB' },
  'de': { name: 'German', url: 'https://alphacephei.com/vosk/models/vosk-model-small-de-0.15.zip', size: '45 MB' },
  'ru': { name: 'Russian', url: 'https://alphacephei.com/vosk/models/vosk-model-small-ru-0.22.zip', size: '45 MB' },
  'pt': { name: 'Portuguese', url: 'https://alphacephei.com/vosk/models/vosk-model-small-pt-0.3.zip', size: '31 MB' },
  'it': { name: 'Italian', url: 'https://alphacephei.com/vosk/models/vosk-model-small-it-0.22.zip', size: '48 MB' },
  'nl': { name: 'Dutch', url: 'https://alphacephei.com/vosk/models/vosk-model-small-nl-0.22.zip', size: '39 MB' },
  'uk': { name: 'Ukrainian', url: 'https://alphacephei.com/vosk/models/vosk-model-small-uk-v3-small.zip', size: '45 MB' },
  'pl': { name: 'Polish', url: 'https://alphacephei.com/vosk/models/vosk-model-small-pl-0.22.zip', size: '47 MB' },
  'ja': { name: 'Japanese', url: 'https://alphacephei.com/vosk/models/vosk-model-small-ja-0.22.zip', size: '48 MB' },
  'zh': { name: 'Chinese', url: 'https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip', size: '42 MB' },
  'tr': { name: 'Turkish', url: 'https://alphacephei.com/vosk/models/vosk-model-small-tr-0.3.zip', size: '35 MB' },
  'vi': { name: 'Vietnamese', url: 'https://alphacephei.com/vosk/models/vosk-model-small-vn-0.4.zip', size: '32 MB' },
  'hi': { name: 'Hindi', url: 'https://alphacephei.com/vosk/models/vosk-model-small-hi-0.22.zip', size: '42 MB' },
  'ko': { name: 'Korean', url: 'https://alphacephei.com/vosk/models/vosk-model-small-ko-0.22.zip', size: '42 MB' }
};

// Bergamot translation models - Mozilla's model registry
// Models translate TO English, then FROM English to target language
const BERGAMOT_MODEL_BASE = 'https://storage.googleapis.com/bergamot-models-sandbox/0.3.3';

// Available translation pairs (source-target)
// Bergamot models are organized as: source language -> English, or English -> target
const BERGAMOT_MODELS = {
  // TO English (for transcription in non-English, translate to English)
  'es-en': { name: 'Spanish → English', size: '17 MB', files: { model: 'esen/model.esen.intgemm.alphas.bin', vocab: 'esen/vocab.esen.spm', lex: 'esen/lex.50.50.esen.s2t.bin' } },
  'de-en': { name: 'German → English', size: '18 MB', files: { model: 'deen/model.deen.intgemm.alphas.bin', vocab: 'deen/vocab.deen.spm', lex: 'deen/lex.50.50.deen.s2t.bin' } },
  'fr-en': { name: 'French → English', size: '17 MB', files: { model: 'fren/model.fren.intgemm.alphas.bin', vocab: 'fren/vocab.fren.spm', lex: 'fren/lex.50.50.fren.s2t.bin' } },
  'it-en': { name: 'Italian → English', size: '16 MB', files: { model: 'iten/model.iten.intgemm.alphas.bin', vocab: 'iten/vocab.iten.spm', lex: 'iten/lex.50.50.iten.s2t.bin' } },
  'pt-en': { name: 'Portuguese → English', size: '17 MB', files: { model: 'pten/model.pten.intgemm.alphas.bin', vocab: 'pten/vocab.pten.spm', lex: 'pten/lex.50.50.pten.s2t.bin' } },
  'ru-en': { name: 'Russian → English', size: '18 MB', files: { model: 'ruen/model.ruen.intgemm.alphas.bin', vocab: 'ruen/vocab.ruen.spm', lex: 'ruen/lex.50.50.ruen.s2t.bin' } },
  'nl-en': { name: 'Dutch → English', size: '17 MB', files: { model: 'nlen/model.nlen.intgemm.alphas.bin', vocab: 'nlen/vocab.nlen.spm', lex: 'nlen/lex.50.50.nlen.s2t.bin' } },
  'pl-en': { name: 'Polish → English', size: '17 MB', files: { model: 'plen/model.plen.intgemm.alphas.bin', vocab: 'plen/vocab.plen.spm', lex: 'plen/lex.50.50.plen.s2t.bin' } },
  'uk-en': { name: 'Ukrainian → English', size: '17 MB', files: { model: 'uken/model.uken.intgemm.alphas.bin', vocab: 'uken/vocab.uken.spm', lex: 'uken/lex.50.50.uken.s2t.bin' } },

  // FROM English (for transcription in English, translate to target)
  'en-es': { name: 'English → Spanish', size: '17 MB', files: { model: 'enes/model.enes.intgemm.alphas.bin', vocab: 'enes/vocab.enes.spm', lex: 'enes/lex.50.50.enes.s2t.bin' } },
  'en-de': { name: 'English → German', size: '18 MB', files: { model: 'ende/model.ende.intgemm.alphas.bin', vocab: 'ende/vocab.ende.spm', lex: 'ende/lex.50.50.ende.s2t.bin' } },
  'en-fr': { name: 'English → French', size: '17 MB', files: { model: 'enfr/model.enfr.intgemm.alphas.bin', vocab: 'enfr/vocab.enfr.spm', lex: 'enfr/lex.50.50.enfr.s2t.bin' } },
  'en-it': { name: 'English → Italian', size: '16 MB', files: { model: 'enit/model.enit.intgemm.alphas.bin', vocab: 'enit/vocab.enit.spm', lex: 'enit/lex.50.50.enit.s2t.bin' } },
  'en-pt': { name: 'English → Portuguese', size: '17 MB', files: { model: 'enpt/model.enpt.intgemm.alphas.bin', vocab: 'enpt/vocab.enpt.spm', lex: 'enpt/lex.50.50.enpt.s2t.bin' } },
  'en-ru': { name: 'English → Russian', size: '18 MB', files: { model: 'enru/model.enru.intgemm.alphas.bin', vocab: 'enru/vocab.enru.spm', lex: 'enru/lex.50.50.enru.s2t.bin' } },
  'en-nl': { name: 'English → Dutch', size: '17 MB', files: { model: 'ennl/model.ennl.intgemm.alphas.bin', vocab: 'ennl/vocab.ennl.spm', lex: 'ennl/lex.50.50.ennl.s2t.bin' } },
  'en-pl': { name: 'English → Polish', size: '17 MB', files: { model: 'enpl/model.enpl.intgemm.alphas.bin', vocab: 'enpl/vocab.enpl.spm', lex: 'enpl/lex.50.50.enpl.s2t.bin' } },
  'en-uk': { name: 'English → Ukrainian', size: '17 MB', files: { model: 'enuk/model.enuk.intgemm.alphas.bin', vocab: 'enuk/vocab.enuk.spm', lex: 'enuk/lex.50.50.enuk.s2t.bin' } }
};

// Translation cache to avoid re-translating the same text
const translationCache = new Map();
const MAX_CACHE_SIZE = 500;

// Partial result translation tracking - no debounce, immediate translation
let currentTranslationId = 0; // Incremented for each new translation request
let lastTranslatedText = ''; // Last successfully translated text to avoid re-translating same content

// Bergamot request tracking for proper response correlation
let bergamotRequestId = 0;
const pendingBergamotRequests = new Map(); // requestId -> { resolve, reject, timeout }
let pendingModelLoad = null; // { resolve, reject } for model loading

// ==================== Bergamot Translation Engine ====================

// Initialize Bergamot translator
async function initBergamot() {
  if (bergamotEngine) {
    return bergamotEngine;
  }

  console.log('Background: Initializing Bergamot translator...');

  try {
    // Use the wrapper script which handles Bergamot initialization
    const wrapperUrl = browser.runtime.getURL('lib/bergamot-wrapper.js');
    const wasmUrl = browser.runtime.getURL('lib/bergamot-translator-worker.wasm');

    // Create worker using the wrapper
    bergamotWorker = new Worker(wrapperUrl);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Bergamot initialization timeout'));
      }, 30000);

      // Set up persistent message handler for all Bergamot responses
      bergamotWorker.onmessage = (e) => {
        const { type, requestId, result, error } = e.data;

        // Handle initialization
        if (type === 'ready') {
          clearTimeout(timeout);
          console.log('Background: Bergamot worker ready');
          bergamotEngine = bergamotWorker;
          resolve(bergamotEngine);
          return;
        }

        // Handle translation responses with request ID correlation
        if (type === 'translation' && requestId !== undefined) {
          const pending = pendingBergamotRequests.get(requestId);
          if (pending) {
            clearTimeout(pending.timeout);
            pendingBergamotRequests.delete(requestId);
            pending.resolve(result);
          }
          return;
        }

        // Handle model loaded response
        if (type === 'modelLoaded') {
          if (pendingModelLoad) {
            pendingModelLoad.resolve(true);
            pendingModelLoad = null;
          }
          return;
        }

        // Handle errors with request ID correlation
        if (type === 'error') {
          if (requestId !== undefined) {
            const pending = pendingBergamotRequests.get(requestId);
            if (pending) {
              clearTimeout(pending.timeout);
              pendingBergamotRequests.delete(requestId);
              pending.resolve(null); // Resolve with null to trigger fallback
            }
          } else if (pendingModelLoad) {
            // Model load error
            pendingModelLoad.reject(new Error(error));
            pendingModelLoad = null;
          } else {
            // Init error
            clearTimeout(timeout);
            console.error('Background: Bergamot init error:', error);
            reject(new Error(error));
          }
          return;
        }
      };

      bergamotWorker.onerror = (e) => {
        clearTimeout(timeout);
        console.error('Background: Bergamot worker error:', e);
        reject(e);
      };

      // Initialize the worker with WASM URL
      bergamotWorker.postMessage({ type: 'init', wasmUrl: wasmUrl });
    });
  } catch (error) {
    console.error('Background: Failed to initialize Bergamot:', error);
    throw error;
  }
}

// Download a file with progress
async function downloadFile(url, onProgress) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download: ${response.status}`);
  }

  const contentLength = response.headers.get('content-length');
  const total = contentLength ? parseInt(contentLength, 10) : 0;

  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    chunks.push(value);
    received += value.length;

    if (onProgress && total > 0) {
      onProgress(received, total);
    }
  }

  const data = new Uint8Array(received);
  let position = 0;
  for (const chunk of chunks) {
    data.set(chunk, position);
    position += chunk.length;
  }

  return data;
}

// Load translation model for a language pair
async function loadTranslationModel(sourceLang, targetLang, tabId) {
  const pair = `${sourceLang}-${targetLang}`;

  // Check if model info exists
  if (!BERGAMOT_MODELS[pair]) {
    console.error('Background: No translation model available for', pair);
    return false;
  }

  // Check if already loaded
  if (translationModelPair === pair && translationModel) {
    console.log('Background: Translation model already loaded for', pair);
    return true;
  }

  translationModelLoading = true;
  const modelInfo = BERGAMOT_MODELS[pair];

  try {
    sendToContent(tabId, { type: 'translationProgress', progress: 5, text: `Checking cached translation model...` });

    // Check cache first
    const cached = await getCachedTranslationModel(pair);
    let modelData, vocabData, lexData;

    if (cached) {
      console.log('Background: Loading translation model from cache...');
      sendToContent(tabId, { type: 'translationProgress', progress: 50, text: 'Loading cached translation model...' });
      modelData = cached.model;
      vocabData = cached.vocab;
      lexData = cached.lex;
    } else {
      console.log('Background: Downloading translation model for', pair);

      // Download model files
      sendToContent(tabId, { type: 'translationProgress', progress: 10, text: `Downloading ${modelInfo.name} model...` });

      const modelUrl = `${BERGAMOT_MODEL_BASE}/${modelInfo.files.model}`;
      const vocabUrl = `${BERGAMOT_MODEL_BASE}/${modelInfo.files.vocab}`;
      const lexUrl = `${BERGAMOT_MODEL_BASE}/${modelInfo.files.lex}`;

      // Download all files
      modelData = await downloadFile(modelUrl, (received, total) => {
        const percent = Math.round((received / total) * 30) + 10;
        sendToContent(tabId, { type: 'translationProgress', progress: percent, text: `Downloading model... ${Math.round(received / 1024 / 1024)}MB` });
      });

      sendToContent(tabId, { type: 'translationProgress', progress: 45, text: 'Downloading vocabulary...' });
      vocabData = await downloadFile(vocabUrl);

      sendToContent(tabId, { type: 'translationProgress', progress: 55, text: 'Downloading lexicon...' });
      lexData = await downloadFile(lexUrl);

      // Cache the model
      sendToContent(tabId, { type: 'translationProgress', progress: 65, text: 'Caching model...' });
      await cacheTranslationModel(pair, modelData, vocabData, lexData);
    }

    // Initialize Bergamot if needed
    sendToContent(tabId, { type: 'translationProgress', progress: 75, text: 'Initializing translator...' });
    await initBergamot();

    // Load the model into the engine
    sendToContent(tabId, { type: 'translationProgress', progress: 85, text: 'Loading model into engine...' });

    // Use the centralized pending model load handler
    const loadPromise = new Promise((resolve, reject) => {
      pendingModelLoad = { resolve, reject };
    });

    bergamotWorker.postMessage({
      type: 'loadModel',
      pair: pair,
      model: modelData,
      vocab: vocabData,
      lex: lexData
    });

    await loadPromise;

    translationModel = true;
    translationModelPair = pair;
    translationModelLoading = false;
    sendToContent(tabId, { type: 'translationProgress', progress: 100, text: 'Translation model ready!' });
    console.log('Background: Translation model loaded for', pair);
    return true;

  } catch (error) {
    console.error('Background: Error loading translation model:', error);
    translationModelLoading = false;
    sendToContent(tabId, { type: 'translationProgress', progress: 0, text: '', error: error.message });
    return false;
  }
}

// Translate text using Bergamot (offline) with fallback to online API
async function translateText(text, sourceLang, targetLang) {
  if (!text || !text.trim() || !targetLang || sourceLang === targetLang) {
    return null;
  }

  const pair = `${sourceLang}-${targetLang}`;
  const cacheKey = `${pair}:${text}`;

  // Check translation cache first - instant return
  if (translationCache.has(cacheKey)) {
    return translationCache.get(cacheKey);
  }

  // Try Bergamot first if model is loaded
  if (translationModel && translationModelPair === pair && bergamotWorker) {
    try {
      const requestId = ++bergamotRequestId;

      const result = await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          pendingBergamotRequests.delete(requestId);
          resolve(null); // Timeout, fall back to online
        }, 10000); // 10 second timeout for individual translations

        // Store the pending request
        pendingBergamotRequests.set(requestId, { resolve, timeout });

        // Send translation request with ID
        bergamotWorker.postMessage({
          type: 'translate',
          text: text,
          pair: pair,
          requestId: requestId
        });
      });

      if (result) {
        // Cache the result
        if (translationCache.size >= MAX_CACHE_SIZE) {
          const firstKey = translationCache.keys().next().value;
          translationCache.delete(firstKey);
        }
        translationCache.set(cacheKey, result);
        return result;
      }
    } catch (error) {
      console.error('Background: Bergamot translation failed:', error);
    }
  }

  // Fallback to MyMemory API (online) - only used if Bergamot fails
  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${sourceLang}|${targetLang}`;
    const response = await fetch(url);

    if (!response.ok) {
      return null;
    }

    const data = await response.json();

    if (data.responseStatus === 200 && data.responseData?.translatedText) {
      const translated = data.responseData.translatedText;

      // Cache the result
      if (translationCache.size >= MAX_CACHE_SIZE) {
        const firstKey = translationCache.keys().next().value;
        translationCache.delete(firstKey);
      }
      translationCache.set(cacheKey, translated);

      return translated;
    }

    return null;
  } catch (error) {
    console.error('Background: Translation fallback error:', error);
    return null;
  }
}

// Get translation pair for source and target languages
function getTranslationPair(sourceLang, targetLang) {
  const direct = `${sourceLang}-${targetLang}`;
  if (BERGAMOT_MODELS[direct]) {
    return direct;
  }
  return null;
}

// Check if Vosk loaded
const voskAvailable = typeof Vosk !== 'undefined';
console.log('Background: Vosk available:', voskAvailable);
if (voskAvailable) {
  console.log('Background: Vosk object:', Vosk);
}

// Send message to content script
function sendToContent(tabId, message) {
  // Track progress for popup reopening
  if (message.type === 'modelProgress') {
    currentProgress = message.progress || 0;
    currentProgressText = message.text || '';
  }

  if (tabId) {
    browser.tabs.sendMessage(tabId, message).catch((e) => {
      console.log('Background: Failed to send to tab', tabId, e);
    });
  }
}

// Load Vosk model - runs async, sends result via message
// Only used for slot 1 (primary language). Slot 2 uses translation.
async function loadModelAsync(langCode, tabId) {
  console.log('Background: loadModelAsync starting for', langCode, 'tab', tabId);

  const modelInfo = VOSK_MODELS[langCode];
  if (!modelInfo) {
    sendToContent(tabId, { type: 'modelLoadResult', error: `No model available for ${langCode}`, slot: 1 });
    modelLoading = false;
    return;
  }

  // Check if model already loaded for this language
  if (model && modelLanguage === langCode) {
    console.log('Background: Model already loaded for', langCode);
    sendToContent(tabId, { type: 'modelLoadResult', success: true, modelLoaded: true, slot: 1 });
    modelLoading = false;
    return;
  }

  activeTabId = tabId;
  loadingSlot = 1;

  try {
    if (!voskAvailable) {
      throw new Error('Vosk library not available in background');
    }

    // Check cache first
    sendToContent(tabId, { type: 'modelProgress', progress: 5, text: 'Checking for cached model...' });
    const cachedData = await getCachedModel(langCode);

    let loadedModel;

    if (cachedData) {
      console.log('Background: Loading model from cache...');
      sendToContent(tabId, { type: 'modelProgress', progress: 50, text: 'Loading cached model...' });

      const blob = new Blob([cachedData], { type: 'application/zip' });
      const blobUrl = URL.createObjectURL(blob);

      try {
        loadedModel = await Vosk.createModel(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    } else {
      console.log('Background: Downloading model...');
      sendToContent(tabId, { type: 'modelProgress', progress: 10, text: `Downloading ${modelInfo.name} model (${modelInfo.size})...` });

      const response = await fetch(modelInfo.url);
      if (!response.ok) {
        throw new Error(`Failed to download model: ${response.status}`);
      }

      const contentLength = response.headers.get('content-length');
      const total = contentLength ? parseInt(contentLength, 10) : 0;

      const reader = response.body.getReader();
      const chunks = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        chunks.push(value);
        received += value.length;

        if (total > 0) {
          const percent = Math.round((received / total) * 50) + 10;
          sendToContent(tabId, {
            type: 'modelProgress',
            progress: percent,
            text: `Downloading ${modelInfo.name} model... ${Math.round(received / 1024 / 1024)}MB / ${Math.round(total / 1024 / 1024)}MB`
          });
        }
      }

      sendToContent(tabId, { type: 'modelProgress', progress: 60, text: 'Processing model data...' });

      const modelData = new Uint8Array(received);
      let position = 0;
      for (const chunk of chunks) {
        modelData.set(chunk, position);
        position += chunk.length;
      }

      sendToContent(tabId, { type: 'modelProgress', progress: 70, text: 'Caching model...' });
      await cacheModel(langCode, modelData.buffer);

      sendToContent(tabId, { type: 'modelProgress', progress: 80, text: 'Initializing model...' });
      const blob = new Blob([modelData], { type: 'application/zip' });
      const blobUrl = URL.createObjectURL(blob);

      try {
        loadedModel = await Vosk.createModel(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }

    // Assign the loaded model (only slot 1 uses speech recognition model)
    model = loadedModel;
    modelLanguage = langCode;
    console.log('Background: Model loaded successfully for', langCode);

    modelLoading = false;
    loadingSlot = 0;
    sendToContent(tabId, { type: 'modelLoadResult', success: true, modelLoaded: true, slot: 1, fromCache: !!cachedData });

  } catch (error) {
    console.error('Background: Error loading model:', error);
    modelLoading = false;
    loadingSlot = 0;
    currentProgress = 0;
    currentProgressText = '';
    model = null;
    modelLanguage = null;
    sendToContent(tabId, { type: 'modelLoadResult', error: error.message || String(error), slot: 1 });
  }
}

// Create recognizer for speech recognition
// Track pending translation to avoid duplicates
let pendingTranslation = null;

function createRecognizerSync(sampleRate) {
  console.log('Background: createRecognizer called');

  if (!model) {
    return { error: 'Model not loaded' };
  }

  try {
    // Clean up existing recognizer
    if (recognizer) {
      try { recognizer.remove(); } catch(e) {}
      recognizer = null;
    }

    const rate = sampleRate || 16000;

    // Create recognizer for speech recognition
    recognizer = new model.KaldiRecognizer(rate);
    recognizer.setWords(true);

    // Handle final results - translate if second language is set
    recognizer.on('result', async (message) => {
      if (activeTabId && message.result && message.result.text) {
        const text = message.result.text;

        // Send original language result
        sendToContent(activeTabId, {
          type: 'recognitionResult',
          text: text,
          isFinal: true,
          slot: 1
        });

        // Translate to second language if set
        if (secondLanguage && modelLanguage) {
          console.log('Background: Translating to', secondLanguage, 'from', modelLanguage);
          const translated = await translateText(text, modelLanguage, secondLanguage);
          console.log('Background: Translation result:', translated ? translated.substring(0, 50) : 'null');
          if (translated && activeTabId) {
            sendToContent(activeTabId, {
              type: 'recognitionResult',
              text: translated,
              isFinal: true,
              slot: 2
            });
          }
        } else {
          console.log('Background: No translation - secondLanguage:', secondLanguage, 'modelLanguage:', modelLanguage);
        }
      }
    });

    // Handle partial results - translate with "latest wins" non-blocking pattern
    recognizer.on('partialresult', (message) => {
      if (activeTabId && message.result && message.result.partial) {
        const text = message.result.partial;

        // Send original language partial result immediately
        sendToContent(activeTabId, {
          type: 'recognitionResult',
          text: text,
          isFinal: false,
          slot: 1
        });

        // Translate with non-blocking "fire and forget" pattern
        if (secondLanguage && modelLanguage && text.trim().length > 0) {
          // Skip if same text already being translated
          if (text === lastTranslatedText) {
            return;
          }

          // Mark this translation request and capture current state
          const thisTranslationId = ++currentTranslationId;
          const capturedTabId = activeTabId;

          // Fire off translation without blocking - don't await
          translateText(text, modelLanguage, secondLanguage).then((translated) => {
            // Only display if this is still the most recent translation
            if (translated && thisTranslationId === currentTranslationId) {
              lastTranslatedText = text;
              sendToContent(capturedTabId, {
                type: 'recognitionResult',
                text: translated,
                isFinal: false,
                slot: 2
              });
            }
          }).catch(() => {
            // Ignore translation errors for partials
          });
        }
      }
    });

    return { success: true, hasTranslation: !!secondLanguage };

  } catch (error) {
    console.error('Background: Error creating recognizer:', error);
    return { error: error.message || String(error) };
  }
}

// Process audio data
function processAudio(audioData) {
  if (!recognizer) return;
  try {
    // Convert Int16 array back to Float32Array for Vosk
    const int16Data = new Int16Array(audioData);
    const float32Data = new Float32Array(int16Data.length);
    for (let i = 0; i < int16Data.length; i++) {
      float32Data[i] = int16Data[i] / 32768.0;
    }

    // Send to recognizer
    recognizer.acceptWaveformFloat(float32Data, 16000);
  } catch (error) {
    console.error('Background: Error processing audio:', error);
  }
}

// Reset recognizer
function resetRecognizer() {
  if (recognizer) {
    try { recognizer.remove(); } catch (e) {}
    recognizer = null;
  }
  pendingTranslation = null;
  // Invalidate any in-flight translations
  currentTranslationId++;
  lastTranslatedText = '';
  return { success: true };
}

// Set second language for translation
function setSecondLanguage(langCode) {
  const oldLang = secondLanguage;
  secondLanguage = langCode || null;
  console.log('Background: Second language changed from', oldLang, 'to', secondLanguage);

  // Clear translation model if language changed
  if (translationModelPair && !translationModelPair.endsWith(`-${langCode}`)) {
    console.log('Background: Clearing translation model, was for', translationModelPair);
    translationModel = null;
    translationModelPair = null;
  }

  return { success: true, secondLanguage: secondLanguage };
}

// Check if translation is available for the current language pair
function isTranslationAvailable() {
  if (!modelLanguage || !secondLanguage) return false;
  const pair = getTranslationPair(modelLanguage, secondLanguage);
  return !!pair;
}

// Load translation model for current languages
async function ensureTranslationModel(tabId) {
  if (!modelLanguage || !secondLanguage) {
    return false;
  }

  const pair = getTranslationPair(modelLanguage, secondLanguage);
  if (!pair) {
    console.log('Background: No translation model available for', modelLanguage, '->', secondLanguage);
    return false;
  }

  if (translationModelPair === pair && translationModel) {
    return true;
  }

  return await loadTranslationModel(modelLanguage, secondLanguage, tabId);
}

// Handle messages - synchronous responses only
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  console.log('Background: Received message:', message.type, 'from tab', tabId);

  switch (message.type) {
    case 'bg-loadModel':
      if (modelLoading) {
        sendResponse({ started: false, error: 'Model already loading' });
      } else {
        modelLoading = true;
        // Only slot 1 loads a model, slot 2 just sets the translation language
        if (message.slot === 2) {
          setSecondLanguage(message.language);
          modelLoading = false;
          sendToContent(tabId, { type: 'modelLoadResult', success: true, modelLoaded: true, slot: 2 });
          sendResponse({ started: true });
        } else {
          loadModelAsync(message.language, tabId);
          sendResponse({ started: true });
        }
      }
      return false;

    case 'bg-createRecognizer':
      sendResponse(createRecognizerSync(message.sampleRate));
      return false;

    case 'bg-processAudio':
      processAudio(message.audio);
      return false;

    case 'bg-reset':
      sendResponse(resetRecognizer());
      return false;

    case 'bg-setSecondLanguage':
      sendResponse(setSecondLanguage(message.language));
      return false;

    case 'bg-loadTranslationModel':
      if (translationModelLoading) {
        sendResponse({ started: false, error: 'Translation model already loading' });
      } else if (!message.sourceLang || !message.targetLang) {
        sendResponse({ started: false, error: 'Missing source or target language' });
      } else {
        loadTranslationModel(message.sourceLang, message.targetLang, tabId).then((success) => {
          // Response already sent via progress messages
        });
        sendResponse({ started: true });
      }
      return false;

    case 'bg-getStatus':
      Promise.all([
        isModelCached(message.language || modelLanguage || 'en'),
        modelLanguage && secondLanguage ? isTranslationModelCached(`${modelLanguage}-${secondLanguage}`) : Promise.resolve(false),
        getCachedTranslationPairs()
      ]).then(([voskCached, translationCached, translationPairs]) => {
        const pair = modelLanguage && secondLanguage ? `${modelLanguage}-${secondLanguage}` : null;
        const translationAvailable = pair ? !!BERGAMOT_MODELS[pair] : false;
        sendResponse({
          modelLoaded: model !== null,
          model2Loaded: translationModel && translationModelPair === pair,
          modelLoading,
          loadingSlot,
          modelLanguage,
          secondLanguage,
          voskAvailable,
          modelCached: voskCached,
          translationModelLoaded: translationModel && translationModelPair === pair,
          translationModelCached: translationCached,
          translationAvailable,
          translationModelLoading,
          cachedTranslationPairs: translationPairs,
          progress: currentProgress,
          progressText: currentProgressText
        });
      });
      return true;

    case 'bg-getTranslationModels':
      sendResponse({ models: BERGAMOT_MODELS });
      return false;

    case 'bg-isTranslationModelCached':
      if (message.sourceLang && message.targetLang) {
        isTranslationModelCached(`${message.sourceLang}-${message.targetLang}`).then((cached) => {
          sendResponse({ cached });
        });
        return true;
      }
      sendResponse({ cached: false });
      return false;

    case 'bg-isModelCached':
      isModelCached(message.language).then((cached) => {
        sendResponse({ cached });
      });
      return true;

    case 'bg-clearCache':
      clearCachedModel(message.language).then((success) => {
        sendResponse({ success });
      });
      return true;

    case 'bg-getCachedLanguages':
      getCachedLanguages().then((languages) => {
        sendResponse({ cachedLanguages: languages });
      });
      return true;

    case 'bg-setActiveTab':
      activeTabId = tabId;
      sendResponse({ success: true });
      return false;

    default:
      return false;
  }
});

// Handle installation
browser.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    console.log('YouTube Auto Subtitles installed');
    browser.storage.local.set({ language: 'en' });
  }
});

// Initialize database on startup
initDB().then(() => {
  console.log('Background: Ready with IndexedDB cache');
}).catch((err) => {
  console.error('Background: IndexedDB init failed, will download models each time:', err);
  console.log('Background: Ready (without cache)');
});
