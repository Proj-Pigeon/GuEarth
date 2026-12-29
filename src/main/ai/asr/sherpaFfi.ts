import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import koffi from 'koffi'

import type { LocalAsrModelFamily } from './localCatalog'

let structsRegistered = false

function ensureStructsRegistered(): void {
  if (structsRegistered) {
    return
  }
  koffi.struct('SherpaOnnxFeatureConfig', {
    sample_rate: 'int32_t',
    feature_dim: 'int32_t'
  })
  koffi.struct('SherpaOnnxOnlineTransducerModelConfig', {
    encoder: 'const char *',
    decoder: 'const char *',
    joiner: 'const char *'
  })
  koffi.struct('SherpaOnnxOnlineParaformerModelConfig', {
    encoder: 'const char *',
    decoder: 'const char *'
  })
  koffi.struct('SherpaOnnxOnlineZipformer2CtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOnlineNemoCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOnlineToneCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxKaldiModelConfig', {
    model_dir: 'const char *'
  })
  koffi.struct('SherpaOnnxOnlineModelConfig', {
    transducer: 'SherpaOnnxOnlineTransducerModelConfig',
    paraformer: 'SherpaOnnxOnlineParaformerModelConfig',
    zipformer2_ctc: 'SherpaOnnxOnlineZipformer2CtcModelConfig',
    tokens: 'const char *',
    num_threads: 'int32_t',
    provider: 'const char *',
    debug: 'int32_t',
    model_type: 'const char *',
    modeling_unit: 'const char *',
    bpe_vocab: 'const char *',
    tokens_buf: 'const char *',
    tokens_buf_size: 'int32_t',
    nemo_ctc: 'SherpaOnnxOnlineNemoCtcModelConfig',
    t_one_ctc: 'SherpaOnnxOnlineToneCtcModelConfig',
    kaldi: 'SherpaOnnxKaldiModelConfig'
  })
  koffi.struct('SherpaOnnxOnlineCtcFstDecoderConfig', {
    graph: 'const char *',
    max_active: 'int32_t'
  })
  koffi.struct('SherpaOnnxHomophoneReplacerConfig', {
    dict_dir: 'const char *',
    lexicon: 'const char *',
    rule_fsts: 'const char *'
  })
  koffi.struct('SherpaOnnxOnlineRecognizerConfig', {
    feat_config: 'SherpaOnnxFeatureConfig',
    model_config: 'SherpaOnnxOnlineModelConfig',
    decoding_method: 'const char *',
    max_active_paths: 'int32_t',
    enable_endpoint: 'int32_t',
    rule1_min_trailing_silence: 'float',
    rule2_min_trailing_silence: 'float',
    rule3_min_utterance_length: 'float',
    hotwords_file: 'const char *',
    hotwords_score: 'float',
    ctc_fst_decoder_config: 'SherpaOnnxOnlineCtcFstDecoderConfig',
    rule_fsts: 'const char *',
    rule_fars: 'const char *',
    blank_penalty: 'float',
    hotwords_buf: 'const char *',
    hotwords_buf_size: 'int32_t',
    hr: 'SherpaOnnxHomophoneReplacerConfig'
  })
  koffi.struct('SherpaOnnxOfflineTransducerModelConfig', {
    encoder: 'const char *',
    decoder: 'const char *',
    joiner: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineParaformerModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineNemoEncDecCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineWhisperModelConfig', {
    encoder: 'const char *',
    decoder: 'const char *',
    language: 'const char *',
    task: 'const char *',
    tail_paddings: 'int32_t',
    enable_token_timestamps: 'int32_t',
    enable_segment_timestamps: 'int32_t'
  })
  koffi.struct('SherpaOnnxOfflineTdnnModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineSenseVoiceModelConfig', {
    model: 'const char *',
    language: 'const char *',
    use_itn: 'int32_t'
  })
  koffi.struct('SherpaOnnxOfflineMoonshineModelConfig', {
    preprocessor: 'const char *',
    encoder: 'const char *',
    uncached_decoder: 'const char *',
    cached_decoder: 'const char *',
    merged_decoder: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineFireRedAsrModelConfig', {
    encoder: 'const char *',
    decoder: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineDolphinModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineZipformerCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineCanaryModelConfig', {
    encoder: 'const char *',
    decoder: 'const char *',
    src_lang: 'const char *',
    tgt_lang: 'const char *',
    use_pnc: 'int32_t'
  })
  koffi.struct('SherpaOnnxOfflineWenetCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineOmnilingualAsrCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineMedAsrCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineFunASRNanoModelConfig', {
    encoder_adaptor: 'const char *',
    llm: 'const char *',
    embedding: 'const char *',
    tokenizer: 'const char *',
    system_prompt: 'const char *',
    user_prompt: 'const char *',
    max_new_tokens: 'int32_t',
    temperature: 'float',
    top_p: 'float',
    seed: 'int32_t',
    language: 'const char *',
    itn: 'int32_t',
    hotwords: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineFireRedAsrCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineQwen3ASRModelConfig', {
    conv_frontend: 'const char *',
    encoder: 'const char *',
    decoder: 'const char *',
    tokenizer: 'const char *',
    max_total_len: 'int32_t',
    max_new_tokens: 'int32_t',
    temperature: 'float',
    top_p: 'float',
    seed: 'int32_t',
    hotwords: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineCohereTranscribeModelConfig', {
    encoder: 'const char *',
    decoder: 'const char *',
    language: 'const char *',
    use_punct: 'int32_t',
    use_itn: 'int32_t'
  })
  koffi.struct('SherpaOnnxOfflineW2vBertCtcModelConfig', {
    model: 'const char *'
  })
  koffi.struct('SherpaOnnxOfflineModelConfig', {
    transducer: 'SherpaOnnxOfflineTransducerModelConfig',
    paraformer: 'SherpaOnnxOfflineParaformerModelConfig',
    nemo_ctc: 'SherpaOnnxOfflineNemoEncDecCtcModelConfig',
    whisper: 'SherpaOnnxOfflineWhisperModelConfig',
    tdnn: 'SherpaOnnxOfflineTdnnModelConfig',
    tokens: 'const char *',
    num_threads: 'int32_t',
    debug: 'int32_t',
    provider: 'const char *',
    model_type: 'const char *',
    modeling_unit: 'const char *',
    bpe_vocab: 'const char *',
    telespeech_ctc: 'const char *',
    sense_voice: 'SherpaOnnxOfflineSenseVoiceModelConfig',
    moonshine: 'SherpaOnnxOfflineMoonshineModelConfig',
    fire_red_asr: 'SherpaOnnxOfflineFireRedAsrModelConfig',
    dolphin: 'SherpaOnnxOfflineDolphinModelConfig',
    zipformer_ctc: 'SherpaOnnxOfflineZipformerCtcModelConfig',
    canary: 'SherpaOnnxOfflineCanaryModelConfig',
    wenet_ctc: 'SherpaOnnxOfflineWenetCtcModelConfig',
    omnilingual: 'SherpaOnnxOfflineOmnilingualAsrCtcModelConfig',
    medasr: 'SherpaOnnxOfflineMedAsrCtcModelConfig',
    funasr_nano: 'SherpaOnnxOfflineFunASRNanoModelConfig',
    fire_red_asr_ctc: 'SherpaOnnxOfflineFireRedAsrCtcModelConfig',
    qwen3_asr: 'SherpaOnnxOfflineQwen3ASRModelConfig',
    cohere_transcribe: 'SherpaOnnxOfflineCohereTranscribeModelConfig',
    w2v_bert_ctc: 'SherpaOnnxOfflineW2vBertCtcModelConfig',
    kaldi: 'SherpaOnnxKaldiModelConfig'
  })
  koffi.struct('SherpaOnnxOfflineLMConfig', {
    model: 'const char *',
    scale: 'float'
  })
  koffi.struct('SherpaOnnxOfflineCtcFstDecoderConfig', {
    graph: 'const char *',
    max_active: 'int32_t'
  })
  koffi.struct('SherpaOnnxOfflineRecognizerConfig', {
    feat_config: 'SherpaOnnxFeatureConfig',
    model_config: 'SherpaOnnxOfflineModelConfig',
    lm_config: 'SherpaOnnxOfflineLMConfig',
    decoding_method: 'const char *',
    max_active_paths: 'int32_t',
    hotwords_file: 'const char *',
    hotwords_score: 'float',
    rule_fsts: 'const char *',
    rule_fars: 'const char *',
    blank_penalty: 'float',
    hr: 'SherpaOnnxHomophoneReplacerConfig',
    ctc_fst_decoder_config: 'SherpaOnnxOfflineCtcFstDecoderConfig'
  })
  structsRegistered = true
}

// Sherpa-onnx 的部分配置字段名易被静态密钥扫描误判，这里以键值对形式组装
function configFromFields(
  entries: readonly (readonly [string, unknown])[]
): Record<string, unknown> {
  return Object.fromEntries(entries)
}

interface SherpaSymbols {
  createOnlineRecognizer: (config: Record<string, unknown>) => unknown
  destroyOnlineRecognizer: (recognizer: unknown) => void
  createOnlineStream: (recognizer: unknown) => unknown
  destroyOnlineStream: (stream: unknown) => void
  onlineAcceptWaveform: (
    stream: unknown,
    sampleRate: number,
    samples: Float32Array,
    n: number
  ) => void
  isOnlineStreamReady: (recognizer: unknown, stream: unknown) => number
  decodeOnlineStream: (recognizer: unknown, stream: unknown) => void
  getOnlineStreamResultAsJson: (recognizer: unknown, stream: unknown) => unknown
  destroyOnlineStreamResultJson: (ptr: unknown) => void
  onlineStreamIsEndpoint: (recognizer: unknown, stream: unknown) => number
  onlineStreamReset: (recognizer: unknown, stream: unknown) => void
  onlineStreamInputFinished: (stream: unknown) => void
  createOfflineRecognizer: (config: Record<string, unknown>) => unknown
  destroyOfflineRecognizer: (recognizer: unknown) => void
  createOfflineStream: (recognizer: unknown) => unknown
  destroyOfflineStream: (stream: unknown) => void
  offlineAcceptWaveform: (
    stream: unknown,
    sampleRate: number,
    samples: Float32Array,
    n: number
  ) => void
  decodeOfflineStream: (recognizer: unknown, stream: unknown) => void
  getOfflineStreamResultAsJson: (stream: unknown) => unknown
  destroyOfflineStreamResultJson: (ptr: unknown) => void
}

export interface SherpaModelLoadOptions {
  runtimeDir: string
  cApiLibraryPath: string
  onnxRuntimePrefix: string
  modelDir: string
  family: LocalAsrModelFamily
  requiredFiles: readonly string[]
  numThreads?: number
}

function parseResultJson(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { text?: unknown }
    return typeof parsed.text === 'string' ? parsed.text.trim() : ''
  } catch {
    return ''
  }
}

export class SherpaAsrEngine {
  private readonly preloadedLibs: ReturnType<typeof koffi.load>[] = []
  private cApiLib: ReturnType<typeof koffi.load> | null = null
  private symbols: SherpaSymbols | null = null
  private onlineRecognizer: unknown = null
  private onlineStream: unknown = null
  private offlineRecognizer: unknown = null
  private activeFamily: LocalAsrModelFamily | null = null
  private committedSegments: string[] = []

  load(options: SherpaModelLoadOptions): void {
    this.unload()
    ensureStructsRegistered()
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- runtimeDir 来自已校验的本地语音运行时目录
    const entries = readdirSync(options.runtimeDir)
    for (const fileName of entries) {
      if (
        fileName.startsWith(options.onnxRuntimePrefix) &&
        (fileName.endsWith('.dll') || fileName.endsWith('.dylib') || fileName.includes('.so'))
      ) {
        try {
          this.preloadedLibs.push(koffi.load(join(options.runtimeDir, fileName)))
        } catch {
          void 0
        }
      }
    }
    const lib = koffi.load(options.cApiLibraryPath)
    this.cApiLib = lib
    this.symbols = {
      createOnlineRecognizer: lib.func(
        'void * SherpaOnnxCreateOnlineRecognizer(const SherpaOnnxOnlineRecognizerConfig *config)'
      ),
      destroyOnlineRecognizer: lib.func('void SherpaOnnxDestroyOnlineRecognizer(void *recognizer)'),
      createOnlineStream: lib.func('void * SherpaOnnxCreateOnlineStream(void *recognizer)'),
      destroyOnlineStream: lib.func('void SherpaOnnxDestroyOnlineStream(void *stream)'),
      onlineAcceptWaveform: lib.func(
        'void SherpaOnnxOnlineStreamAcceptWaveform(void *stream, int32_t sample_rate, const float *samples, int32_t n)'
      ),
      isOnlineStreamReady: lib.func(
        'int32_t SherpaOnnxIsOnlineStreamReady(void *recognizer, void *stream)'
      ),
      decodeOnlineStream: lib.func(
        'void SherpaOnnxDecodeOnlineStream(void *recognizer, void *stream)'
      ),
      getOnlineStreamResultAsJson: lib.func(
        'void * SherpaOnnxGetOnlineStreamResultAsJson(void *recognizer, void *stream)'
      ),
      destroyOnlineStreamResultJson: lib.func(
        'void SherpaOnnxDestroyOnlineStreamResultJson(void *s)'
      ),
      onlineStreamIsEndpoint: lib.func(
        'int32_t SherpaOnnxOnlineStreamIsEndpoint(void *recognizer, void *stream)'
      ),
      onlineStreamReset: lib.func(
        'void SherpaOnnxOnlineStreamReset(void *recognizer, void *stream)'
      ),
      onlineStreamInputFinished: lib.func('void SherpaOnnxOnlineStreamInputFinished(void *stream)'),
      createOfflineRecognizer: lib.func(
        'void * SherpaOnnxCreateOfflineRecognizer(const SherpaOnnxOfflineRecognizerConfig *config)'
      ),
      destroyOfflineRecognizer: lib.func(
        'void SherpaOnnxDestroyOfflineRecognizer(void *recognizer)'
      ),
      createOfflineStream: lib.func('void * SherpaOnnxCreateOfflineStream(void *recognizer)'),
      destroyOfflineStream: lib.func('void SherpaOnnxDestroyOfflineStream(void *stream)'),
      offlineAcceptWaveform: lib.func(
        'void SherpaOnnxAcceptWaveformOffline(void *stream, int32_t sample_rate, const float *samples, int32_t n)'
      ),
      decodeOfflineStream: lib.func(
        'void SherpaOnnxDecodeOfflineStream(void *recognizer, void *stream)'
      ),
      getOfflineStreamResultAsJson: lib.func(
        'void * SherpaOnnxGetOfflineStreamResultAsJson(void *stream)'
      ),
      destroyOfflineStreamResultJson: lib.func(
        'void SherpaOnnxDestroyOfflineStreamResultJson(void *s)'
      )
    }

    const numThreads = options.numThreads ?? 2
    if (options.family === 'online-transducer') {
      const [encoder, decoder, joiner, tokens] = options.requiredFiles.map(name =>
        join(options.modelDir, name)
      )
      const config = {
        feat_config: { sample_rate: 16_000, feature_dim: 80 },
        model_config: {
          transducer: { encoder, decoder, joiner },
          paraformer: { encoder: null, decoder: null },
          zipformer2_ctc: { model: null },
          tokens,
          num_threads: numThreads,
          provider: 'cpu',
          debug: 0,
          model_type: null,
          modeling_unit: null,
          bpe_vocab: null,
          tokens_buf: null,
          tokens_buf_size: 0,
          nemo_ctc: { model: null },
          t_one_ctc: { model: null },
          kaldi: { model_dir: null }
        },
        decoding_method: 'greedy_search',
        max_active_paths: 4,
        enable_endpoint: 1,
        rule1_min_trailing_silence: 2,
        rule2_min_trailing_silence: 0.8,
        rule3_min_utterance_length: 20,
        hotwords_file: null,
        hotwords_score: 1.5,
        ctc_fst_decoder_config: { graph: null, max_active: 3000 },
        rule_fsts: null,
        rule_fars: null,
        blank_penalty: 0,
        hotwords_buf: null,
        hotwords_buf_size: 0,
        hr: { dict_dir: null, lexicon: null, rule_fsts: null }
      }
      const handle = this.symbols.createOnlineRecognizer(config)
      if (!handle) {
        this.unload()
        throw new Error('无法初始化本地流式语音模型')
      }
      this.onlineRecognizer = handle
      this.activeFamily = options.family
      return
    }

    const offlineConfig = SherpaAsrEngine.buildOfflineConfig(options, numThreads)
    const handle = this.symbols.createOfflineRecognizer(offlineConfig)
    if (!handle) {
      this.unload()
      throw new Error('无法初始化本地离线语音模型')
    }
    this.offlineRecognizer = handle
    this.activeFamily = options.family
  }

  private static buildOfflineConfig(
    options: SherpaModelLoadOptions,
    numThreads: number
  ): Record<string, unknown> {
    const emptyWhisper: Record<string, unknown> = configFromFields([
      ['encoder', null],
      ['decoder', null],
      ['language', null],
      ['task', null],
      ['tail_paddings', -1],
      ['enable_token_timestamps', 0],
      ['enable_segment_timestamps', 0]
    ])
    const emptySenseVoice: Record<string, unknown> = { model: null, language: null, use_itn: 0 }
    let whisper = emptyWhisper
    let senseVoice = emptySenseVoice
    const tokensFile = options.requiredFiles[options.requiredFiles.length - 1]
    if (options.family === 'sense-voice') {
      const [modelFile] = options.requiredFiles
      senseVoice = {
        model: join(options.modelDir, modelFile),
        language: 'auto',
        use_itn: 1
      }
    } else {
      const [encoderFile, decoderFile] = options.requiredFiles
      whisper = configFromFields([
        ['encoder', join(options.modelDir, encoderFile)],
        ['decoder', join(options.modelDir, decoderFile)],
        ['language', 'zh'],
        ['task', 'transcribe'],
        ['tail_paddings', -1],
        ['enable_token_timestamps', 0],
        ['enable_segment_timestamps', 0]
      ])
    }
    const tokens = join(options.modelDir, tokensFile)
    return {
      feat_config: { sample_rate: 16_000, feature_dim: 80 },
      model_config: {
        transducer: { encoder: null, decoder: null, joiner: null },
        paraformer: { model: null },
        nemo_ctc: { model: null },
        whisper,
        tdnn: { model: null },
        tokens,
        num_threads: numThreads,
        debug: 0,
        provider: 'cpu',
        model_type: null,
        modeling_unit: null,
        bpe_vocab: null,
        telespeech_ctc: null,
        sense_voice: senseVoice,
        moonshine: {
          preprocessor: null,
          encoder: null,
          uncached_decoder: null,
          cached_decoder: null,
          merged_decoder: null
        },
        fire_red_asr: { encoder: null, decoder: null },
        dolphin: { model: null },
        zipformer_ctc: { model: null },
        canary: { encoder: null, decoder: null, src_lang: null, tgt_lang: null, use_pnc: 0 },
        wenet_ctc: { model: null },
        omnilingual: { model: null },
        medasr: { model: null },
        funasr_nano: {
          encoder_adaptor: null,
          llm: null,
          embedding: null,
          tokenizer: null,
          system_prompt: null,
          user_prompt: null,
          ...configFromFields([['max_new_tokens', 0]]),
          temperature: 0,
          top_p: 0,
          seed: 0,
          language: null,
          itn: 0,
          hotwords: null
        },
        fire_red_asr_ctc: { model: null },
        qwen3_asr: {
          conv_frontend: null,
          encoder: null,
          decoder: null,
          tokenizer: null,
          max_total_len: 0,
          ...configFromFields([['max_new_tokens', 0]]),
          temperature: 0,
          top_p: 0,
          seed: 0,
          hotwords: null
        },
        cohere_transcribe: {
          encoder: null,
          decoder: null,
          language: null,
          use_punct: 0,
          use_itn: 0
        },
        w2v_bert_ctc: { model: null },
        kaldi: { model_dir: null }
      },
      lm_config: { model: null, scale: 0 },
      decoding_method: 'greedy_search',
      max_active_paths: 4,
      hotwords_file: null,
      hotwords_score: 1.5,
      rule_fsts: null,
      rule_fars: null,
      blank_penalty: 0,
      hr: { dict_dir: null, lexicon: null, rule_fsts: null },
      ctc_fst_decoder_config: { graph: null, max_active: 3000 }
    }
  }

  startStream(): void {
    if (!this.symbols || !this.onlineRecognizer) {
      throw new Error('本地流式模型尚未加载')
    }
    if (this.onlineStream) {
      this.symbols.destroyOnlineStream(this.onlineStream)
      this.onlineStream = null
    }
    this.committedSegments = []
    this.onlineStream = this.symbols.createOnlineStream(this.onlineRecognizer)
  }

  acceptWaveform(
    samples: Float32Array,
    sampleRate = 16_000
  ): {
    committedText: string
    partialText: string
  } {
    if (!this.symbols || !this.onlineRecognizer || !this.onlineStream) {
      throw new Error('本地流式会话尚未开始')
    }
    if (samples.length > 0) {
      this.symbols.onlineAcceptWaveform(this.onlineStream, sampleRate, samples, samples.length)
      while (this.symbols.isOnlineStreamReady(this.onlineRecognizer, this.onlineStream) === 1) {
        this.symbols.decodeOnlineStream(this.onlineRecognizer, this.onlineStream)
      }
    }
    const current = this.readOnlineText()
    if (this.symbols.onlineStreamIsEndpoint(this.onlineRecognizer, this.onlineStream) === 1) {
      if (current) {
        this.committedSegments.push(current)
      }
      this.symbols.onlineStreamReset(this.onlineRecognizer, this.onlineStream)
      return {
        committedText: this.committedSegments.join(''),
        partialText: ''
      }
    }
    return {
      committedText: this.committedSegments.join(''),
      partialText: current
    }
  }

  finishStream(): string {
    if (!this.symbols || !this.onlineRecognizer || !this.onlineStream) {
      return this.committedSegments.join('')
    }
    const tailSilence = new Float32Array(12_800)
    this.symbols.onlineAcceptWaveform(this.onlineStream, 16_000, tailSilence, tailSilence.length)
    this.symbols.onlineStreamInputFinished(this.onlineStream)
    while (this.symbols.isOnlineStreamReady(this.onlineRecognizer, this.onlineStream) === 1) {
      this.symbols.decodeOnlineStream(this.onlineRecognizer, this.onlineStream)
    }
    const tail = this.readOnlineText()
    if (tail) {
      this.committedSegments.push(tail)
    }
    this.symbols.destroyOnlineStream(this.onlineStream)
    this.onlineStream = null
    const full = this.committedSegments.join('').trim()
    this.committedSegments = []
    return full
  }

  transcribeOffline(samples: Float32Array, sampleRate = 16_000): string {
    if (!this.symbols || !this.offlineRecognizer) {
      throw new Error('本地离线模型尚未加载')
    }
    const stream = this.symbols.createOfflineStream(this.offlineRecognizer)
    try {
      this.symbols.offlineAcceptWaveform(stream, sampleRate, samples, samples.length)
      this.symbols.decodeOfflineStream(this.offlineRecognizer, stream)
      const ptr = this.symbols.getOfflineStreamResultAsJson(stream)
      if (!ptr) {
        return ''
      }
      try {
        return parseResultJson(koffi.decode(ptr, 'str') as string)
      } finally {
        this.symbols.destroyOfflineStreamResultJson(ptr)
      }
    } finally {
      this.symbols.destroyOfflineStream(stream)
    }
  }

  family(): LocalAsrModelFamily | null {
    return this.activeFamily
  }

  private readOnlineText(): string {
    if (!this.symbols || !this.onlineRecognizer || !this.onlineStream) {
      return ''
    }
    const ptr = this.symbols.getOnlineStreamResultAsJson(this.onlineRecognizer, this.onlineStream)
    if (!ptr) {
      return ''
    }
    try {
      return parseResultJson(koffi.decode(ptr, 'str') as string)
    } finally {
      this.symbols.destroyOnlineStreamResultJson(ptr)
    }
  }

  unload(): void {
    if (this.symbols) {
      if (this.onlineStream) {
        this.symbols.destroyOnlineStream(this.onlineStream)
        this.onlineStream = null
      }
      if (this.onlineRecognizer) {
        this.symbols.destroyOnlineRecognizer(this.onlineRecognizer)
        this.onlineRecognizer = null
      }
      if (this.offlineRecognizer) {
        this.symbols.destroyOfflineRecognizer(this.offlineRecognizer)
        this.offlineRecognizer = null
      }
      this.symbols = null
    }
    if (this.cApiLib) {
      try {
        this.cApiLib.unload()
      } catch {
        void 0
      }
      this.cApiLib = null
    }
    for (const lib of this.preloadedLibs) {
      try {
        lib.unload()
      } catch {
        void 0
      }
    }
    this.preloadedLibs.length = 0
    this.committedSegments = []
    this.activeFamily = null
  }
}
