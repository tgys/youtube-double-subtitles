// This iframe runs in extension context, not subject to YouTube's CSP
console.log('Vosk Frame: Script starting...');

let model = null;
let recognizer = null;

// Check if Vosk loaded
if (typeof Vosk === 'undefined') {
  console.error('Vosk Frame: ERROR - Vosk library not loaded!');
} else {
  console.log('Vosk Frame: Vosk library loaded OK', Vosk);
}

// Listen for messages from content script
window.addEventListener('message', async (event) => {
  const { type, data, id } = event.data;

  console.log('Vosk Frame: Received message', type, id);

  try {
    switch (type) {
      case 'loadModel':
        console.log('Vosk Frame: Loading model', data.url);

        if (typeof Vosk === 'undefined') {
          throw new Error('Vosk library not available');
        }

        console.log('Vosk Frame: Calling Vosk.createModel...');
        model = await Vosk.createModel(data.url);
        console.log('Vosk Frame: Model created', model);
        window.parent.postMessage({ type: 'modelLoaded', id, success: true }, '*');
        break;

      case 'createRecognizer':
        if (!model) {
          throw new Error('Model not loaded');
        }
        recognizer = new model.KaldiRecognizer(data.sampleRate || 16000);
        recognizer.setWords(true);

        recognizer.on('result', (message) => {
          window.parent.postMessage({
            type: 'result',
            data: message.result
          }, '*');
        });

        recognizer.on('partialresult', (message) => {
          window.parent.postMessage({
            type: 'partialResult',
            data: message.result
          }, '*');
        });

        window.parent.postMessage({ type: 'recognizerCreated', id, success: true }, '*');
        break;

      case 'acceptWaveform':
        if (!recognizer) {
          throw new Error('Recognizer not created');
        }
        // Convert array back to Int16Array
        const audioData = new Int16Array(data.audio);
        recognizer.acceptWaveform(audioData);
        break;

      case 'reset':
        if (recognizer) {
          recognizer.remove();
          recognizer = null;
        }
        window.parent.postMessage({ type: 'reset', id, success: true }, '*');
        break;
    }
  } catch (error) {
    console.error('Vosk Frame Error:', error);
    console.error('Vosk Frame Error Stack:', error.stack);
    window.parent.postMessage({
      type: 'error',
      id,
      error: error.message || error.toString()
    }, '*');
  }
});

// Signal that frame is ready
console.log('Vosk Frame: Sending frameReady to parent');
window.parent.postMessage({ type: 'frameReady' }, '*');
console.log('Vosk Frame: Initialization complete');
