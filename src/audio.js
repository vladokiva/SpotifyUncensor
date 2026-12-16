export class Replacement {
  constructor(adapter) {
    this.adapter = adapter;
    this.abort = null;
    this.session = null;
    this.error = null;
  }

  stop(keepVolume = false) {
    this.abort?.abort();
    this.abort = null;
    try {
      this.session?.dispose();
    } finally {
      this.session = null;
      this.retry = null;
      if (!keepVolume) this.adapter.restore();
    }
  }

  play(record) {
    this.stop(Boolean(this.adapter.prepareMute));
    this.error = null;
    this.abort = new AbortController();
    return this.attempt(record, this.abort.signal, 0);
  }

  fail(error) {
    const retry = this.retry;
    this.retry = null;
    if (retry) void retry(error);
  }

  async attempt(record, signal, attempt) {
    let session;
    const recover = async error => {
      if (signal.aborted) return false;
      this.error = error?.message ?? 'Ошибка воспроизведения';
      try {
        session?.dispose();
      } finally {
        this.session = null;
        this.adapter.restore();
      }
      if (attempt === 1) return false;
      await new Promise(resolve => setTimeout(resolve, 1200));
      if (signal.aborted) return false;
      return this.attempt(record, signal, 1);
    };
    try {
      if (attempt === 0) this.adapter.prepareMute?.();
      session = await this.adapter.open(record.audioUrl, signal, record.cacheAudio !== false, attempt === 1);
      if (signal.aborted) {
        session.dispose();
        return false;
      }
      await session.start();
      if (signal.aborted) {
        session.dispose();
        return false;
      }
      this.adapter.mute();
      this.session = session;
      this.retry = recover;
      this.error = null;
      return true;
    } catch (error) {
      return recover(error);
    }
  }
}
