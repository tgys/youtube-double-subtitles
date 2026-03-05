// YouTube Auto Subtitles - Content Script
// Uses Vosk for offline speech recognition via background script

(function() {
  'use strict';

  console.log('YouTube Auto Subtitles: Content script loading...');

  // Browser API compatibility
  const browserAPI = typeof browser !== 'undefined' ? browser : chrome;

  // Vosk model URLs - small models for faster download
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

  // State
  let isRecognizing = false;
  let subtitleContainer = null;
  let currentLanguage = 'en';
  let currentLanguage2 = '';
  let audioContext = null;
  let processor = null;
  let mediaStreamSource = null;
  let modelLoading = false;
  let modelLoaded = false;
  let model2Loaded = false;
  let modelLoadResolver = null;

  // Subtitle streaming state - synchronized for both languages
  let currentLine1 = null;
  let currentLine2 = null;
  let sharedFadeOutTimer = null;
  let isVideoPaused = false;
  let videoPauseHandlersSet = false;
  const SUBTITLE_FADE_DELAY = 4000;

  // Create subtitle container
  function createSubtitleContainer() {
    if (subtitleContainer && document.contains(subtitleContainer)) return;

    subtitleContainer = document.createElement('div');
    subtitleContainer.id = 'yas-subtitle-container';
    subtitleContainer.className = 'yas-subtitle-container';

    const player = document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
    if (player) {
      player.appendChild(subtitleContainer);
    }
  }

  // Clear both subtitle lines (synchronized reset)
  function clearBothLines() {
    if (currentLine1 && currentLine1.parentNode) {
      currentLine1.remove();
    }
    if (currentLine2 && currentLine2.parentNode) {
      currentLine2.remove();
    }
    currentLine1 = null;
    currentLine2 = null;
  }

  // Fade out both lines together
  function fadeOutBothLines() {
    [currentLine1, currentLine2].forEach(line => {
      if (line) {
        line.classList.add('yas-fade-out');
      }
    });
    setTimeout(() => {
      clearBothLines();
    }, 500);
  }

  // Reset shared fade timer (called when either line updates)
  function resetFadeTimer() {
    if (sharedFadeOutTimer) {
      clearTimeout(sharedFadeOutTimer);
      sharedFadeOutTimer = null;
    }
    // Don't start fade timer if video is paused
    if (isVideoPaused) {
      return;
    }
    sharedFadeOutTimer = setTimeout(() => {
      fadeOutBothLines();
      sharedFadeOutTimer = null;
    }, SUBTITLE_FADE_DELAY);
  }

  // Handle video pause/play events
  function setupVideoPauseHandlers(video) {
    if (videoPauseHandlersSet) return;
    videoPauseHandlersSet = true;

    video.addEventListener('pause', () => {
      isVideoPaused = true;
      // Cancel fade timer when paused - subtitles stay on screen
      if (sharedFadeOutTimer) {
        clearTimeout(sharedFadeOutTimer);
        sharedFadeOutTimer = null;
      }
    });

    video.addEventListener('play', () => {
      isVideoPaused = false;
      // Restart fade timer if there are subtitles on screen
      if (currentLine1 || currentLine2) {
        resetFadeTimer();
      }
    });
  }

  // Display subtitle - streaming approach: reuse element, trim when too wide
  // slot: 1 = primary (top), 2 = secondary (bottom)
  // Primary line controls synchronization - when it trims, secondary also resets
  function displaySubtitle(text, isFinal, slot = 1) {
    if (!subtitleContainer) createSubtitleContainer();
    if (!text || !text.trim()) return;

    const isSlot2 = slot === 2;
    let currentLine = isSlot2 ? currentLine2 : currentLine1;
    const lang = isSlot2 ? currentLanguage2 : currentLanguage;

    // Reset shared fade timer since we have new content
    resetFadeTimer();

    // Remove fade-out class from both lines if present
    if (currentLine1) currentLine1.classList.remove('yas-fade-out');
    if (currentLine2) currentLine2.classList.remove('yas-fade-out');

    // Get or create current line element
    if (!currentLine || !document.contains(currentLine)) {
      currentLine = document.createElement('div');
      currentLine.className = 'yas-subtitle-line';
      currentLine.dataset.slot = slot;

      // Insert in correct position
      if (isSlot2) {
        subtitleContainer.appendChild(currentLine);
        currentLine2 = currentLine;
      } else {
        // Primary goes first (top)
        if (currentLine2 && currentLine2.parentNode === subtitleContainer) {
          subtitleContainer.insertBefore(currentLine, currentLine2);
        } else {
          subtitleContainer.insertBefore(currentLine, subtitleContainer.firstChild);
        }
        currentLine1 = currentLine;
      }
    }

    // RTL support
    const rtlLangs = ['fa', 'ar', 'he', 'ur'];
    if (rtlLangs.includes(lang)) {
      currentLine.setAttribute('dir', 'rtl');
    } else {
      currentLine.removeAttribute('dir');
    }

    // Update text content directly (no DOM recreation)
    currentLine.textContent = text;
    currentLine.className = 'yas-subtitle-line' + (isFinal ? ' yas-final' : ' yas-interim') + (isSlot2 ? ' yas-secondary' : '');
    currentLine.dataset.slot = slot;

    // Check if line is too wide and trim from start if needed
    const maxWidth = (subtitleContainer.offsetWidth || window.innerWidth) * 0.85;
    if (currentLine.scrollWidth > maxWidth) {
      const words = text.split(' ');

      if (!isSlot2) {
        // Primary line too wide - trim it without clearing translation
        // This keeps translation visible and in sync
        while (words.length > 4) {
          words.shift();
        }
        currentLine.textContent = words.join(' ');
      } else {
        // Secondary line too wide - trim it independently
        while (words.length > 4 && currentLine.scrollWidth > maxWidth) {
          words.shift();
          currentLine.textContent = words.join(' ');
        }
      }
    }
  }

  // Show status message
  function showStatus(message) {
    displaySubtitle(message, true, 1);
  }

  // Notify popup
  function notifyPopup(message) {
    browserAPI.runtime.sendMessage(message).catch(() => {});
  }

  // Load Vosk model via background script (slot 1 only)
  // Slot 2 uses translation, not a separate model
  async function loadModel(langCode, slot = 1) {
    // Slot 2 just sets the translation language - no model needed
    if (slot === 2) {
      console.log('YouTube Auto Subtitles: Setting translation target language:', langCode);
      currentLanguage2 = langCode;
      browserAPI.runtime.sendMessage({ type: 'bg-setSecondLanguage', language: langCode });
      model2Loaded = true;
      browserAPI.storage.local.set({ language2: langCode });
      notifyPopup({ type: 'status', isRecognizing: false, loading: false, modelLoaded: true, slot: 2 });
      return;
    }

    if (modelLoading) {
      console.log('YouTube Auto Subtitles: Model already loading, please wait');
      return;
    }

    const modelInfo = VOSK_MODELS[langCode];
    if (!modelInfo) {
      notifyPopup({ type: 'status', isRecognizing: false, error: `No model for ${langCode}`, slot });
      return;
    }

    modelLoading = true;
    modelLoaded = false;
    notifyPopup({ type: 'status', isRecognizing: false, loading: true, progress: 0, slot });

    try {
      console.log('YouTube Auto Subtitles: Loading model via background script for', langCode);

      // Create a promise that will be resolved when we get the modelLoadResult message
      const loadPromise = new Promise((resolve, reject) => {
        modelLoadResolver = { resolve, reject, slot: 1 };
        setTimeout(() => {
          if (modelLoadResolver) {
            modelLoadResolver.reject(new Error('Model load timeout'));
            modelLoadResolver = null;
          }
        }, 300000);
      });

      // Start the load
      const response = await browserAPI.runtime.sendMessage({
        type: 'bg-loadModel',
        language: langCode,
        slot: 1
      });

      console.log('YouTube Auto Subtitles: Load model start response:', response);

      if (!response || !response.started) {
        throw new Error(response?.error || 'Failed to start model loading');
      }

      // Wait for the result message
      await loadPromise;

      // If we get here, model loaded successfully
      console.log('YouTube Auto Subtitles: Model loaded successfully');
      notifyPopup({ type: 'status', isRecognizing: false, loading: false, modelLoaded: true, slot: 1 });

    } catch (error) {
      console.error('YouTube Auto Subtitles: Error loading model:', error);
      modelLoading = false;
      modelLoaded = false;
      const errorMsg = error.message || String(error);
      notifyPopup({ type: 'status', isRecognizing: false, error: errorMsg, slot: 1 });
    }
  }

  // Start recognition
  async function startRecognition() {
    if (isRecognizing) {
      console.log('YouTube Auto Subtitles: Already recognizing');
      return;
    }

    const video = document.querySelector('video');
    if (!video) {
      showStatus('No video found on page');
      notifyPopup({ type: 'status', isRecognizing: false, error: 'No video found' });
      return;
    }

    // Set up pause/play handlers to keep subtitles on screen when paused
    isVideoPaused = video.paused;
    setupVideoPauseHandlers(video);

    // Load speech recognition model if not loaded
    if (!modelLoaded) {
      showStatus('Loading speech recognition model...');
      await loadModel(currentLanguage);
      if (!modelLoaded) {
        return;
      }
    }

    // Load translation model if second language is set
    if (currentLanguage2 && !model2Loaded) {
      showStatus('Loading translation model...');
      const translationResult = await browserAPI.runtime.sendMessage({
        type: 'bg-loadTranslationModel',
        sourceLang: currentLanguage,
        targetLang: currentLanguage2
      });
      if (translationResult && translationResult.started) {
        // Wait for translation model to load with faster polling
        await new Promise((resolve) => {
          const checkLoaded = setInterval(async () => {
            const status = await browserAPI.runtime.sendMessage({ type: 'bg-getStatus' });
            if (status && status.translationModelLoaded) {
              model2Loaded = true;
              clearInterval(checkLoaded);
              resolve();
            } else if (status && !status.translationModelLoading) {
              // Loading finished but failed
              clearInterval(checkLoaded);
              resolve();
            }
          }, 200); // Faster polling for responsiveness
          // Timeout after 120 seconds for larger models
          setTimeout(() => {
            clearInterval(checkLoaded);
            resolve();
          }, 120000);
        });
      }
    }

    try {
      showStatus('Starting audio capture...');
      console.log('YouTube Auto Subtitles: Starting recognition');

      // Tell background to set this tab as active
      browserAPI.runtime.sendMessage({ type: 'bg-setActiveTab' });

      // Create recognizer in background
      const recognizerResult = await browserAPI.runtime.sendMessage({
        type: 'bg-createRecognizer',
        sampleRate: 16000
      });

      if (recognizerResult.error) {
        throw new Error(recognizerResult.error);
      }

      // Create audio context at 16kHz (Vosk requirement)
      audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });

      // Use createMediaElementSource to tap into video audio
      // This takes over audio routing, so we MUST connect to destination for playback
      mediaStreamSource = audioContext.createMediaElementSource(video);
      console.log('YouTube Auto Subtitles: Connected to video audio');

      // Create script processor for audio processing
      const bufferSize = 4096;
      processor = audioContext.createScriptProcessor(bufferSize, 1, 1);

      processor.onaudioprocess = (e) => {
        if (!isRecognizing) return;

        try {
          const inputData = e.inputBuffer.getChannelData(0);

          // Convert float32 to int16
          const int16Data = new Int16Array(inputData.length);
          for (let i = 0; i < inputData.length; i++) {
            const s = Math.max(-1, Math.min(1, inputData[i]));
            int16Data[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
          }

          // Send audio to background script
          browserAPI.runtime.sendMessage({
            type: 'bg-processAudio',
            audio: Array.from(int16Data)
          }).catch(() => {});

        } catch (err) {
          console.error('YouTube Auto Subtitles: Audio processing error', err);
        }
      };

      // Connect audio pipeline
      // Source -> Destination (for playback - audio continues to speakers)
      mediaStreamSource.connect(audioContext.destination);
      // Source -> Processor -> silent gain (for analysis - processor must be connected to run)
      const silentGain = audioContext.createGain();
      silentGain.gain.value = 0;
      mediaStreamSource.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(audioContext.destination);

      isRecognizing = true;
      showStatus('Listening to video audio...');
      console.log('YouTube Auto Subtitles: Recognition started successfully');
      notifyPopup({ type: 'status', isRecognizing: true, modelLoaded: true });

    } catch (error) {
      console.error('YouTube Auto Subtitles: Error starting recognition:', error);
      showStatus(`Error: ${error.message}`);
      notifyPopup({ type: 'status', isRecognizing: false, error: error.message });
      stopRecognition();
    }
  }

  // Stop recognition
  function stopRecognition() {
    console.log('YouTube Auto Subtitles: Stopping recognition');
    isRecognizing = false;

    // Clear shared subtitle fade timer
    if (sharedFadeOutTimer) {
      clearTimeout(sharedFadeOutTimer);
      sharedFadeOutTimer = null;
    }

    if (processor) {
      try {
        processor.disconnect();
      } catch (e) {}
      processor = null;
    }

    if (mediaStreamSource) {
      try {
        mediaStreamSource.disconnect();
      } catch (e) {}
      mediaStreamSource = null;
    }

    if (audioContext && audioContext.state !== 'closed') {
      try {
        audioContext.close();
      } catch (e) {}
      audioContext = null;
    }

    // Reset recognizers in background
    browserAPI.runtime.sendMessage({ type: 'bg-reset' }).catch(() => {});

    notifyPopup({ type: 'status', isRecognizing: false, modelLoaded, model2Loaded });
  }

  // Set language
  async function setLanguage(langCode, slot = 1) {
    console.log('YouTube Auto Subtitles: Setting language to', langCode, 'slot', slot);

    if (slot === 2) {
      if (langCode !== currentLanguage2) {
        currentLanguage2 = langCode;
        // Slot 2 uses translation - notify background
        browserAPI.runtime.sendMessage({ type: 'bg-setSecondLanguage', language: langCode });
        // If there's a second language selected, mark it as "loaded" (no model needed)
        model2Loaded = !!langCode;
        browserAPI.storage.local.set({ language2: langCode });
        notifyPopup({ type: 'status', isRecognizing: false, model2Loaded: model2Loaded, language2: langCode });
      }
    } else {
      if (langCode !== currentLanguage) {
        stopRecognition();
        currentLanguage = langCode;
        modelLoaded = false;
        browserAPI.storage.local.set({ language: langCode });
        notifyPopup({ type: 'status', isRecognizing: false, modelLoaded: false, language: langCode });
      }
    }
  }

  // Listen for messages from background script and popup
  console.log('YouTube Auto Subtitles: Registering message listener...');
  browserAPI.runtime.onMessage.addListener((message, sender, sendResponse) => {
    console.log('YouTube Auto Subtitles: Received message:', message.type);

    switch (message.type) {
      // Messages from popup
      case 'toggle':
        if (isRecognizing) {
          stopRecognition();
          sendResponse({ isRecognizing: false, modelLoaded, model2Loaded });
        } else {
          startRecognition().then(() => {
            sendResponse({ isRecognizing, modelLoaded, model2Loaded });
          });
          return true; // async response
        }
        break;

      case 'start':
        startRecognition().then(() => {
          sendResponse({ isRecognizing });
        });
        return true;

      case 'stop':
        stopRecognition();
        sendResponse({ isRecognizing: false });
        break;

      case 'setLanguage':
        setLanguage(message.language, message.slot || 1).then(() => {
          sendResponse({
            language: currentLanguage,
            language2: currentLanguage2
          });
        });
        return true;

      case 'loadModel':
        const slot = message.slot || 1;
        const lang = slot === 2 ? (message.language || currentLanguage2) : (message.language || currentLanguage);
        loadModel(lang, slot).then(() => {
          sendResponse({
            modelLoaded: slot === 2 ? model2Loaded : modelLoaded,
            loading: false,
            slot
          });
        });
        return true;

      case 'getStatus':
        // Get current progress and cached languages from background
        Promise.all([
          browserAPI.runtime.sendMessage({ type: 'bg-getStatus', language: currentLanguage }),
          browserAPI.runtime.sendMessage({ type: 'bg-getCachedLanguages' })
        ]).then(([bgStatus, cacheStatus]) => {
          sendResponse({
            isRecognizing,
            language: currentLanguage,
            language2: currentLanguage2,
            languages: VOSK_MODELS,
            modelLoaded: bgStatus?.modelLoaded || modelLoaded,
            model2Loaded: bgStatus?.model2Loaded || model2Loaded,
            modelLoading: bgStatus?.modelLoading || modelLoading,
            progress: bgStatus?.progress || 0,
            progressText: bgStatus?.progressText || '',
            cachedLanguages: cacheStatus?.cachedLanguages || []
          });
        }).catch(() => {
          sendResponse({
            isRecognizing,
            language: currentLanguage,
            language2: currentLanguage2,
            languages: VOSK_MODELS,
            modelLoaded,
            model2Loaded,
            modelLoading,
            cachedLanguages: []
          });
        });
        return true; // async response

      case 'getLanguages':
        sendResponse({ languages: VOSK_MODELS });
        break;

      // Messages from background script
      case 'recognitionResult':
        displaySubtitle(message.text, message.isFinal, message.slot || 1);
        break;

      case 'modelProgress':
        notifyPopup({
          type: 'status',
          loading: true,
          progress: message.progress,
          progressText: message.text,
          slot: message.slot
        });
        break;

      case 'translationProgress':
        // Forward translation progress to popup
        notifyPopup({
          type: 'translationProgress',
          progress: message.progress,
          text: message.text,
          error: message.error
        });
        break;

      case 'modelLoadResult':
        console.log('YouTube Auto Subtitles: Model load result:', message);
        const resultSlot = message.slot || 1;
        if (message.success) {
          if (resultSlot === 2) {
            model2Loaded = true;
          } else {
            modelLoaded = true;
          }
          modelLoading = false;
          if (modelLoadResolver && modelLoadResolver.slot === resultSlot) {
            modelLoadResolver.resolve();
            modelLoadResolver = null;
          }
        } else if (message.error) {
          if (resultSlot === 2) {
            model2Loaded = false;
          } else {
            modelLoaded = false;
          }
          modelLoading = false;
          if (modelLoadResolver && modelLoadResolver.slot === resultSlot) {
            modelLoadResolver.reject(new Error(message.error));
            modelLoadResolver = null;
          }
        }
        break;
    }
    return true;
  });

  // Initialize
  function init() {
    console.log('YouTube Auto Subtitles: Initializing...');
    createSubtitleContainer();

    // Load saved language preferences
    browserAPI.storage.local.get(['language', 'language2']).then((result) => {
      if (result.language && VOSK_MODELS[result.language]) {
        currentLanguage = result.language;
      }
      if (result.language2 && VOSK_MODELS[result.language2]) {
        currentLanguage2 = result.language2;
        // Notify background about saved translation language
        browserAPI.runtime.sendMessage({ type: 'bg-setSecondLanguage', language: currentLanguage2 });
        model2Loaded = true;
      }
      console.log('YouTube Auto Subtitles: Ready! Languages:', currentLanguage, currentLanguage2 ? `+ translation to ${currentLanguage2}` : '(no translation)');
    }).catch((err) => {
      console.error('YouTube Auto Subtitles: Error loading settings:', err);
    });

    // Check background script status
    browserAPI.runtime.sendMessage({ type: 'bg-getStatus' }).then((status) => {
      if (status) {
        console.log('YouTube Auto Subtitles: Background status:', status);
        if (!status.voskAvailable) {
          console.error('YouTube Auto Subtitles: Vosk not available in background');
        }
        modelLoaded = status.modelLoaded && status.modelLanguage === currentLanguage;
        // Second language uses translation - ready if we have a target language
        model2Loaded = !!currentLanguage2;
        modelLoading = status.modelLoading;
      }
    }).catch((err) => {
      console.error('YouTube Auto Subtitles: Error checking background status:', err);
    });
  }

  // Run when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
