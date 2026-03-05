// Bergamot Translation Wrapper
// Handles communication between background script and Bergamot WASM module

let bergamotModule = null;
let translationService = null;
let loadedModels = new Map();

// Initialize the Bergamot module
async function initBergamot(wasmUrl) {
  if (bergamotModule) {
    return bergamotModule;
  }

  return new Promise((resolve, reject) => {
    // Set up Module configuration before loading
    self.Module = {
      locateFile: (path) => {
        if (path.endsWith('.wasm')) {
          return wasmUrl;
        }
        return path;
      },
      onRuntimeInitialized: () => {
        console.log('Bergamot: WASM runtime initialized');
        bergamotModule = self.Module;

        // Create translation service
        try {
          translationService = new bergamotModule.BlockingService({
            cacheSize: 2000
          });
          console.log('Bergamot: Translation service created');
          resolve(bergamotModule);
        } catch (error) {
          console.error('Bergamot: Failed to create translation service:', error);
          reject(error);
        }
      },
      onAbort: (what) => {
        console.error('Bergamot: Module aborted:', what);
        reject(new Error('Bergamot module aborted: ' + what));
      }
    };

    // Import the main bergamot worker script
    try {
      importScripts('bergamot-translator-worker.js');
    } catch (error) {
      console.error('Bergamot: Failed to load worker script:', error);
      reject(error);
    }
  });
}

// Load a translation model
function loadModel(pair, modelData, vocabData, lexData) {
  if (!translationService) {
    throw new Error('Translation service not initialized');
  }

  if (loadedModels.has(pair)) {
    console.log('Bergamot: Model already loaded for', pair);
    return loadedModels.get(pair);
  }

  console.log('Bergamot: Loading model for', pair);

  try {
    // Create aligned memory for model files
    const modelBuffer = new bergamotModule.AlignedMemory(modelData.byteLength, 256);
    const vocabBuffer = new bergamotModule.AlignedMemory(vocabData.byteLength, 256);
    const lexBuffer = new bergamotModule.AlignedMemory(lexData.byteLength, 256);

    // Copy data to aligned buffers
    const modelView = modelBuffer.getByteArrayView();
    const vocabView = vocabBuffer.getByteArrayView();
    const lexView = lexBuffer.getByteArrayView();

    modelView.set(new Uint8Array(modelData));
    vocabView.set(new Uint8Array(vocabData));
    lexView.set(new Uint8Array(lexData));

    // Create model configuration
    const modelConfig = {
      modelFile: modelBuffer,
      vocabFile: vocabBuffer,
      shortlistFile: lexBuffer
    };

    // Create the translation model
    const model = new bergamotModule.TranslationModel(modelConfig);
    loadedModels.set(pair, model);

    console.log('Bergamot: Model loaded successfully for', pair);
    return model;
  } catch (error) {
    console.error('Bergamot: Error loading model:', error);
    throw error;
  }
}

// Translate text
function translate(text, pair) {
  if (!translationService) {
    throw new Error('Translation service not initialized');
  }

  const model = loadedModels.get(pair);
  if (!model) {
    throw new Error('Model not loaded for ' + pair);
  }

  try {
    // Create input vector
    const input = new bergamotModule.VectorString();
    input.push_back(text);

    // Create response options
    const options = new bergamotModule.ResponseOptions();

    // Translate
    const result = translationService.translate(model, input, options);

    // Extract translated text
    let translated = '';
    if (result.size() > 0) {
      translated = result.get(0).getTranslatedText();
    }

    // Clean up
    input.delete();
    options.delete();
    result.delete();

    return translated;
  } catch (error) {
    console.error('Bergamot: Translation error:', error);
    throw error;
  }
}

// Handle messages from the main thread
self.onmessage = async function(e) {
  const { type, ...data } = e.data;

  try {
    switch (type) {
      case 'init':
        await initBergamot(data.wasmUrl);
        self.postMessage({ type: 'ready' });
        break;

      case 'loadModel':
        loadModel(data.pair, data.model.buffer || data.model, data.vocab.buffer || data.vocab, data.lex.buffer || data.lex);
        self.postMessage({ type: 'modelLoaded', pair: data.pair });
        break;

      case 'translate':
        const result = translate(data.text, data.pair);
        self.postMessage({ type: 'translation', result: result, requestId: data.requestId });
        break;

      default:
        console.warn('Bergamot: Unknown message type:', type);
    }
  } catch (error) {
    self.postMessage({ type: 'error', error: error.message, requestId: data.requestId });
  }
};

console.log('Bergamot wrapper loaded');
