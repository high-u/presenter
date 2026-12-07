# presenter

フォルダ内の PDF スライドをブラウザに表示し、エージェントが音声で発表する。

## 前提条件

- Node.js 22.18 以上
- GitHub CLI
- Chrome
- 次の API サーバーが起動していること
    - [llama.cpp](https://github.com/ggml-org/llama.cpp): `http://127.0.0.1:9931/v1` を使う。
    - [speech.cpp](https://github.com/nyosegawa/speech.cpp): `/v1/audio/speech` を使う。
- Agent Skills 対応の AI エージェント
    - ここでは [pi](https://github.com/earendil-works/pi) を使う。

## 構築

```
git clone https://github.com/high-u/presenter.git
cd presenter
```

```
cd client
npm i
npm run build
```

```
cd server
npm i
```

スキルのインストール

```
gh skill install ./ presenter --from-local --agent pi
```

## 起動

### llama.cpp（例）

```
CUDA_VISIBLE_DEVICES=0 \
llama serve -hf unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL \
  -np 1 -fa on -ctv q8_0 -ctk q8_0 \
  -c 32768 --n-cpu-moe 99 \
  --threads 6 --threads-batch 12 \
  --moe-cache-mib 9216 \
  --alias gemma-4-26b-a4b-it
```

### speech.cpp（例）

```
CUDA_VISIBLE_DEVICES=0 \
  ./bin/speech serve irodori-tts:q8_0 \
  --device Vulkan1 \
  --host 0.0.0.0 \
  --port 8081 \
  --add-voice heroine=voices/heroine.voice.gguf \
  --voice heroine \
  --seed 42 \
  --steps 40 \
  --truncation-factor 0.7
```

MeanFlow 版（`irodori-tts-mf`）は 4 ステップで合成するため速い。ただし、数字や長い文で読み間違いが増えやすい。`--steps` と `--truncation-factor` は通常版用の設定なので指定しない。

```
CUDA_VISIBLE_DEVICES=0 \
  ./bin/speech serve irodori-tts-mf \
  --device Vulkan1 \
  --host 0.0.0.0 \
  --port 8081 \
  --add-voice heroine=voices/heroine.voice.gguf \
  --voice heroine \
  --seed 42
```

### presenter

引数には、スライド（PDF）を置いたフォルダを指定する。フォルダ直下の PDF が一覧に並ぶ。

```
cd server
PRESENTER_PORT=3000 \
  SPEECH_API_BASE_URL=http://127.0.0.1:8081 \
  CLIENT_PUBLIC_DIR=../client/dist \
  npm start -- ../examples
```

文と文の間は、環境変数 `SPEECH_SENTENCE_PAUSE_MS`（ミリ秒）で変えられる。指定しない場合は 700。

### pi

```
PRESENTER_API_BASE_URL=http://127.0.0.1:3000 \
  PI_CODING_AGENT_DIR=./.pi/agent \
  pi --no-skills --skill ./.pi/skills/presenter
```

## 実行

1. Chrome で http://127.0.0.1:3000 を開き、「音声を有効にして開始」を押す。スライドの一覧が表示される。
2. pi で指示する。スライドはエージェントが一覧から選んで開く。

```
presenter のスライドでプレゼンをはじめて
```

