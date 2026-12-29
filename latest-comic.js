(function initializeLatestComic(global) {
  const RECORD_LIFETIME_MS = 7 * 86400000;

  /**
   * Finds the newest published comic while sparing the source site.
   * Published comics never disappear, and "not there yet" answers are remembered
   * across visits so the same missing date is not requested on every launch.
   * @param {object} options
   * @param {Function} options.exists - Resolves true when a comic date is published
   * @param {object} options.dates - DATE_UTILS instance
   * @param {Function} options.load - Returns persisted state
   * @param {Function} options.save - Persists state
   * @param {number} options.backgroundTtlMs - How long a miss stops automatic checks
   * @param {number} options.explicitTtlMs - How long a miss stops checks the reader asked for
   * @returns {object} Finder API
   */
  function createLatestComicFinder({
    exists,
    dates,
    load,
    save,
    backgroundTtlMs,
    explicitTtlMs,
    now = Date.now
  }) {
    const toKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

    function read() {
      const state = load() || {};
      return {
        latest: typeof state.latest === 'string' ? state.latest : null,
        missing: state.missing && typeof state.missing === 'object' ? state.missing : {}
      };
    }

    function write(state) {
      // Keep misses long enough that only the first unpublished date needs re-checking
      const oldest = now() - RECORD_LIFETIME_MS;
      for (const [key, checkedAt] of Object.entries(state.missing)) {
        if (key <= state.latest || !(checkedAt > oldest)) delete state.missing[key];
      }
      save(state);
    }

    /** Records a date that is known to be published. */
    function remember(date) {
      const state = read();
      const key = toKey(date);
      delete state.missing[key];
      if (!state.latest || key > state.latest) state.latest = key;
      write(state);
    }

    /** @returns {Date|null} Newest known comic, ignoring knowledge older than today */
    function known() {
      const { latest } = read();
      if (!latest || latest < toKey(dates.getStartupComicDate())) return null;
      return latest <= toKey(dates.getLatestComicCandidateDate()) ? dates.parseLocalDate(latest) : null;
    }

    const recentlyMissing = (key, ttl) => now() - read().missing[key] < ttl;

    async function probe(date) {
      if (await exists(date)) {
        remember(date);
        return true;
      }
      const state = read();
      state.missing[toKey(date)] = now();
      write(state);
      return false;
    }

    function firstDateAfter(date) {
      const next = new Date(date);
      next.setDate(next.getDate() + 1);
      return dates.moveToComicPublishDate(next, 1);
    }

    let searching = null;

    /**
     * Finds the newest published comic. Once known, the date after it is checked
     * first, so a week without news costs at most one request per `ttl`.
     * @param {object} [options]
     * @param {boolean} [options.explicit] - The reader asked, so accept less stale answers
     * @returns {Promise<Date|null>} Newest published comic
     */
    function find({ explicit = false } = {}) {
      if (searching && !explicit) return searching;
      const run = search(explicit ? explicitTtlMs : backgroundTtlMs).finally(() => {
        if (searching === run) searching = null;
      });
      searching = run;
      return run;
    }

    async function search(ttl) {
      const published = known();

      if (published) {
        const next = firstDateAfter(published);
        if (next > dates.getLatestComicCandidateDate()) return published;
        if (recentlyMissing(toKey(next), ttl) || !await probe(next)) return published;
      }

      const floor = new Date(dates.getStartupComicDate());
      floor.setDate(floor.getDate() - 7);
      let date = new Date(dates.getLatestComicCandidateDate());

      while (date >= floor) {
        date = dates.moveToComicPublishDate(date, -1);
        const newest = known();
        if (newest && date <= newest) return newest;
        if (!recentlyMissing(toKey(date), ttl) && await probe(date)) return new Date(date);
        date.setDate(date.getDate() - 1);
      }
      return published;
    }

    return Object.freeze({ find, known, remember });
  }

  global.LATEST_COMIC = Object.freeze({ createLatestComicFinder });
})(globalThis);
