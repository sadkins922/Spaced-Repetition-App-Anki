export type AudioPlaybackMode = 'embedded' | 'tts' | 'none';

class StudyAudioController {
  private activeAudio: HTMLAudioElement | null = null;
  private activeBlobUrl: string | null = null;

  stop(): void {
    if (this.activeAudio) {
      this.activeAudio.pause();
      this.activeAudio.src = '';
      this.activeAudio = null;
    }
    if (this.activeBlobUrl) {
      URL.revokeObjectURL(this.activeBlobUrl);
      this.activeBlobUrl = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speech synthesis cancel exceptions
      }
    }
  }

  async playEmbeddedBlob(blob: Blob): Promise<boolean> {
    this.stop();
    const url = URL.createObjectURL(blob);
    this.activeBlobUrl = url;
    const audio = new Audio(url);
    this.activeAudio = audio;

    audio.addEventListener(
      'ended',
      () => {
        if (this.activeBlobUrl === url) {
          URL.revokeObjectURL(url);
          this.activeBlobUrl = null;
          this.activeAudio = null;
        }
      },
      { once: true },
    );

    try {
      await audio.play();
      return true;
    } catch {
      return false;
    }
  }

  speakText(text: string): boolean {
    this.stop();
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (!cleaned) {
      return false;
    }
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return false;
    }

    try {
      const utterance = new SpeechSynthesisUtterance(cleaned);
      utterance.lang = 'en-US';
      utterance.rate = 0.96;

      const voices = window.speechSynthesis.getVoices();
      const englishVoice =
        voices.find((v) => v.lang === 'en-US' && v.localService) ??
        voices.find((v) => v.lang.startsWith('en-US')) ??
        voices.find((v) => v.lang.startsWith('en'));

      if (englishVoice) {
        utterance.voice = englishVoice;
      }

      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      return false;
    }
  }
}

export const studyAudio = new StudyAudioController();
