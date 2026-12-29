(function initializeViewMode(global) {
  const NO_SWIPE_SELECTOR = '.toolbar, .settings-panel, .settings-icons-container, .app-footer, .comic-status, .update-notification-inner, .keyboard-hint-inner, button, a, input, label';

  /**
   * Keeps gestures meant for controls, pinch-zoom or panning from changing the comic.
   * @param {TouchEvent} event - touchstart event
   * @returns {boolean}
   */
  function isSwipeBlocked(event) {
    if (event.touches?.length > 1) return true;
    if (global.visualViewport?.scale > 1.01) return true;
    return Boolean(event.target?.closest?.(NO_SWIPE_SELECTOR));
  }

  /** @returns {boolean} True when vertical gestures should scroll the page instead */
  function isPageScrollable() {
    const root = global.document.documentElement;
    return root.scrollHeight > root.clientHeight + 1;
  }

  /** @returns {boolean} True for phones; tablets and desktops already have room for the comic */
  function isPhone(userAgent = global.navigator.userAgent) {
    return /iPhone|iPod/i.test(userAgent) || (/Android/i.test(userAgent) && /Mobile/i.test(userAgent));
  }

  /**
   * Installed phone apps rotate with the device, so tapping is only for browser tabs.
   * iPhones keep it when installed because iOS honors the rotation lock.
   * @param {boolean} installed - Whether the app runs standalone
   * @returns {boolean}
   */
  function canTapToRotate(installed, userAgent = global.navigator.userAgent) {
    return isPhone(userAgent) && (!installed || /iPhone|iPod/i.test(userAgent));
  }

  /**
   * Sizes a fullscreen comic, turning wide strips sideways on a portrait screen.
   * @param {HTMLImageElement} image
   * @param {number} margin - Fraction of the screen to fill
   */
  function fitFullscreenImage(image, margin) {
    const { naturalWidth, naturalHeight } = image;
    if (!naturalWidth || !naturalHeight) return;

    const rotated = global.innerHeight > global.innerWidth && naturalWidth > naturalHeight;
    const boxWidth = rotated ? global.innerHeight : global.innerWidth;
    const boxHeight = rotated ? global.innerWidth : global.innerHeight;
    const scale = Math.min(boxWidth / naturalWidth, boxHeight / naturalHeight) * margin;

    image.classList.toggle('is-rotated', rotated);
    Object.assign(image.style, {
      width: `${naturalWidth * scale}px`,
      height: `${naturalHeight * scale}px`,
      position: 'fixed',
      transformOrigin: 'center center',
      maxWidth: 'none',
      maxHeight: 'none',
      zIndex: '10001',
      boxShadow: '0 5px 15px rgba(0,0,0,0.3)'
    });
  }

  /**
   * Converts screen movement to the reader's view of a comic turned 90 degrees clockwise.
   * @returns {{x: number, y: number}}
   */
  function toReaderAxes(deltaX, deltaY, rotated) {
    return rotated ? { x: deltaY, y: -deltaX } : { x: deltaX, y: deltaY };
  }

  /**
   * Uses the device orientation, not the window shape, so split screen is not mistaken for a turned phone.
   * @returns {boolean}
   */
  function isDeviceLandscape() {
    return (global.screen.orientation?.type || '').includes('landscape') || Math.abs(global.orientation) === 90;
  }

  global.VIEW_MODE = Object.freeze({
    isDeviceLandscape,
    isSwipeBlocked,
    isPageScrollable,
    isPhone,
    canTapToRotate,
    fitFullscreenImage,
    toReaderAxes
  });
})(globalThis);
