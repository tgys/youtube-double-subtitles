// YouTube Auto Subtitles - Popup Script (Vosk version)

document.addEventListener('DOMContentLoaded', async () => {
  const toggleBtn = document.getElementById('toggleBtn');
  const loadModelBtn = document.getElementById('loadModelBtn');
  const loadModel2Btn = document.getElementById('loadModel2Btn');
  const btnIcon = document.getElementById('btnIcon');
  const btnText = document.getElementById('btnText');
  const languageSelect = document.getElementById('languageSelect');
  const language2Select = document.getElementById('language2Select');
  const statusIndicator = document.getElementById('statusIndicator');
  const infoBox = document.getElementById('infoBox');
  const infoText = document.getElementById('infoText');
  const errorBox = document.getElementById('errorBox');
  const errorText = document.getElementById('errorText');
  const modelStatus = document.getElementById('modelStatus');
  const progressFill = document.getElementById('progressFill');
  const progressText = document.getElementById('progressText');

  let isRecognizing = false;
  let modelLoaded = false;
  let model2Loaded = false;
  let currentTab = null;
  let cachedLanguages = [];

  // Check if we're on YouTube
  async function checkYouTube() {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    currentTab = tabs[0];

    if (!currentTab?.url?.includes('youtube.com')) {
      document.querySelector('.popup-content').innerHTML = `
        <div class="not-youtube">
          <h2>Not on YouTube</h2>
          <p>Navigate to a YouTube video to use this extension.</p>
        </div>
      `;
      return false;
    }
    return true;
  }

  // Send message to content script
  async function sendMessage(message) {
    try {
      return await browser.tabs.sendMessage(currentTab.id, message);
    } catch (error) {
      console.error('Error sending message:', error);
      showError('Cannot communicate with page. Try refreshing YouTube.');
      return null;
    }
  }

  // Update UI state
  function updateUI(recognizing, loaded, loaded2) {
    isRecognizing = recognizing;
    modelLoaded = loaded;
    model2Loaded = loaded2 || false;

    const lang2 = language2Select.value;

    // Check if selected languages are cached by looking at dropdown label text
    const getSelectedText = (select) => {
      const idx = select.selectedIndex;
      if (idx >= 0 && select.options[idx]) {
        return select.options[idx].textContent;
      }
      return '';
    };
    const lang1Text = getSelectedText(languageSelect);
    const lang1Cached = lang1Text.includes('[Downloaded]');

    // Primary language is ready if loaded in memory OR cached on disk
    const lang1Ready = loaded || lang1Cached;
    // Second language uses translation (no model needed), so it's always ready if selected
    const lang2Ready = true;

    if (recognizing) {
      toggleBtn.classList.add('active');
      btnIcon.textContent = '■';
      btnText.textContent = 'Stop';
      statusIndicator.classList.add('active');
      statusIndicator.classList.remove('error');
      if (lang2) {
        infoText.textContent = 'Transcribing and translating...';
      } else {
        infoText.textContent = 'Generating subtitles from video audio...';
      }
      loadModelBtn.classList.add('hidden');
      loadModel2Btn.classList.add('hidden');
      hideProgress();
    } else {
      toggleBtn.classList.remove('active');
      btnIcon.textContent = '▶';
      btnText.textContent = 'Start';
      statusIndicator.classList.remove('active');

      // Primary language model - hide button if loaded or cached
      if (lang1Ready) {
        loadModelBtn.classList.add('hidden');
      } else {
        loadModelBtn.classList.remove('hidden');
      }

      // Second language uses translation - always hide download button
      loadModel2Btn.classList.add('hidden');

      // Can start if primary model is loaded or cached
      if (lang1Ready) {
        toggleBtn.disabled = false;
        if (lang1Cached && !loaded) {
          infoText.textContent = 'Model cached. Click Start to begin.';
        } else if (lang2) {
          infoText.textContent = 'Ready. Subtitles will be translated to ' + getSelectedText(language2Select).split(' ')[0] + '.';
        } else {
          infoText.textContent = 'Model ready. Click Start to begin.';
        }
        hideProgress();
      } else {
        infoText.textContent = 'Download a language model to begin.';
        toggleBtn.disabled = true;
      }
    }
  }

  // Show progress
  function showProgress(percent, text) {
    modelStatus.classList.remove('hidden');
    progressFill.style.width = `${percent}%`;
    progressText.textContent = text || `Downloading: ${percent}%`;
    loadModelBtn.classList.add('hidden');
    toggleBtn.disabled = true;
  }

  // Hide progress
  function hideProgress() {
    modelStatus.classList.add('hidden');
  }

  // Show error message
  function showError(message) {
    errorBox.classList.remove('hidden');
    errorText.textContent = message;
    statusIndicator.classList.add('error');
    hideProgress();
  }

  // Hide error message
  function hideError() {
    errorBox.classList.add('hidden');
    statusIndicator.classList.remove('error');
  }

  // Populate language dropdowns
  function populateLanguages(languages, currentLang, currentLang2, cached = []) {
    cachedLanguages = cached;
    languageSelect.innerHTML = '';
    language2Select.innerHTML = '<option value="">None</option>';

    const sortedLangs = Object.entries(languages).sort((a, b) =>
      a[1].name.localeCompare(b[1].name)
    );

    sortedLangs.forEach(([code, info]) => {
      const isCached = cached.includes(code);
      const label = isCached
        ? `${info.name} [Downloaded]`
        : `${info.name} (${info.size})`;

      const option = document.createElement('option');
      option.value = code;
      option.textContent = label;
      if (code === currentLang) {
        option.selected = true;
      }
      languageSelect.appendChild(option);

      // Also add to second language dropdown
      const option2 = document.createElement('option');
      option2.value = code;
      option2.textContent = label;
      if (code === currentLang2) {
        option2.selected = true;
      }
      language2Select.appendChild(option2);
    });
  }

  // Initialize
  async function init() {
    const isYouTube = await checkYouTube();
    if (!isYouTube) return;

    // Get current status
    const status = await sendMessage({ type: 'getStatus' });
    if (status) {
      populateLanguages(status.languages, status.language, status.language2, status.cachedLanguages || []);

      // Hide primary download button if language is cached
      const lang1Option = languageSelect.options[languageSelect.selectedIndex];
      if (lang1Option && lang1Option.textContent.includes('[Downloaded]')) {
        loadModelBtn.classList.add('hidden');
      }

      // Always hide second language download button (uses translation, not a model)
      loadModel2Btn.classList.add('hidden');

      if (status.modelLoading) {
        // Model is currently loading - show actual progress
        const progress = status.progress || 10;
        const text = status.progressText || 'Downloading model...';
        showProgress(progress, text);
        toggleBtn.disabled = true;
        loadModelBtn.classList.add('hidden');
      } else {
        // Second language is always ready since it uses translation
        const lang2Ready = !!language2Select.value;
        updateUI(status.isRecognizing, status.modelLoaded, lang2Ready);
      }

      if (status.error) {
        showError(status.error);
      }
    }
  }

  // Toggle button click
  toggleBtn.addEventListener('click', async () => {
    hideError();
    const response = await sendMessage({ type: 'toggle' });
    if (response) {
      updateUI(response.isRecognizing, response.modelLoaded, response.model2Loaded || model2Loaded);
      if (response.error) {
        showError(response.error);
      }
    }
  });

  // Update dropdown label to show downloaded status
  function markLanguageAsDownloaded(langCode) {
    if (!cachedLanguages.includes(langCode)) {
      cachedLanguages.push(langCode);
    }
    // Update both dropdowns
    [languageSelect, language2Select].forEach(select => {
      const option = select.querySelector(`option[value="${langCode}"]`);
      if (option && !option.textContent.includes('[Downloaded]')) {
        const name = option.textContent.replace(/\s*\([^)]+\)\s*$/, '');
        option.textContent = `${name} [Downloaded]`;
      }
    });
  }

  // Load primary model button click
  loadModelBtn.addEventListener('click', async () => {
    hideError();
    showProgress(5, 'Starting download...');
    loadModelBtn.disabled = true;

    const lang = languageSelect.value;
    const response = await sendMessage({
      type: 'loadModel',
      language: lang,
      slot: 1
    });

    loadModelBtn.disabled = false;

    if (response) {
      if (response.error) {
        hideProgress();
        showError(response.error);
      } else if (response.modelLoaded) {
        hideProgress();
        markLanguageAsDownloaded(lang);
        updateUI(false, true, model2Loaded);
      }
    }
  });

  // Load second model button click (kept for backwards compatibility, but rarely used)
  // Second language now uses translation, so this just sets the target language
  loadModel2Btn.addEventListener('click', async () => {
    const lang = language2Select.value;
    if (lang) {
      await sendMessage({
        type: 'setLanguage',
        language: lang,
        slot: 2
      });
      updateUI(false, modelLoaded, true);
      infoText.textContent = `Translation to ${language2Select.options[language2Select.selectedIndex]?.textContent.split(' ')[0]} enabled.`;
    }
  });

  // Primary language change
  languageSelect.addEventListener('change', async () => {
    hideError();
    hideProgress();
    modelLoaded = false;

    const lang = languageSelect.value;
    const selectedText = languageSelect.options[languageSelect.selectedIndex]?.textContent || '';
    const isCached = selectedText.includes('[Downloaded]');

    updateUI(false, false, model2Loaded);

    if (isCached) {
      infoText.textContent = `${selectedText} is cached. Click Start to begin.`;
    } else {
      infoText.textContent = `Selected ${selectedText}. Download model to continue.`;
    }

    await sendMessage({
      type: 'setLanguage',
      language: lang,
      slot: 1
    });
  });

  // Second language change (translation target)
  language2Select.addEventListener('change', async () => {
    hideError();
    hideProgress();

    const lang2 = language2Select.value;
    const selectedText = language2Select.options[language2Select.selectedIndex]?.textContent || '';
    const langName = selectedText.split(' ')[0]; // Get just the language name

    // Second language uses translation - always ready once selected
    model2Loaded = !!lang2;

    if (lang2) {
      updateUI(false, modelLoaded, true);
      infoText.textContent = `Translation to ${langName} enabled. Click Start to begin.`;
    } else {
      updateUI(false, modelLoaded, false);
      if (modelLoaded) {
        infoText.textContent = 'Model ready. Click Start to begin.';
      }
    }

    await sendMessage({
      type: 'setLanguage',
      language: lang2,
      slot: 2
    });
  });

  // Listen for status updates from content script
  browser.runtime.onMessage.addListener((message) => {
    if (message.type === 'status') {
      if (message.loading) {
        const percent = message.progress !== undefined ? message.progress : 0;
        const text = message.progressText || `Downloading: ${percent}%`;
        showProgress(percent, text);
      } else if (message.modelLoaded !== undefined) {
        hideProgress();
        // Slot 2 uses translation, so only slot 1 loads a model
        const loaded1 = message.slot === 2 ? modelLoaded : message.modelLoaded;
        const loaded2 = message.slot === 2 ? true : model2Loaded;

        // Mark the downloaded language in the dropdown (only for slot 1)
        if (message.modelLoaded && message.slot !== 2) {
          const lang = languageSelect.value;
          if (lang) markLanguageAsDownloaded(lang);
        }

        updateUI(message.isRecognizing, loaded1, loaded2);
        if (message.modelLoaded && message.slot !== 2) {
          infoText.textContent = 'Model loaded! Click Start to begin.';
        } else if (message.slot === 2) {
          infoText.textContent = 'Translation enabled. Click Start to begin.';
        }
      } else {
        updateUI(message.isRecognizing, message.modelLoaded, message.model2Loaded);
      }

      if (message.error) {
        hideProgress();
        showError(message.error);
      }
    }

    // Handle translation model progress
    if (message.type === 'translationProgress') {
      if (message.error) {
        hideProgress();
        showError(message.error);
      } else {
        const percent = message.progress !== undefined ? message.progress : 0;
        const text = message.text || `Loading translation: ${percent}%`;
        showProgress(percent, text);

        if (percent >= 100) {
          hideProgress();
          model2Loaded = true;
          updateUI(false, modelLoaded, true);
          infoText.textContent = 'Translation model ready!';
        }
      }
    }
  });

  // Initialize
  init();
});
