"""Mac-only Whisper worker. 16 kHz mono signed PCM arrives via stdin, never a file."""
import hashlib
import json
import os
import struct
import sys
from pathlib import Path

import numpy as np
import torch
import whisper

model_path = Path.home() / '.cache' / 'whisper' / 'small.pt'
# Use only the installed multilingual checkpoint. Never fetch models during a recording.
digest = hashlib.sha256()
with model_path.open('rb') as source:
    for data in iter(lambda: source.read(1024 * 1024), b''):
        digest.update(data)
if digest.hexdigest() != '9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794':
    raise RuntimeError('Whisper checkpoint mismatch')
torch.set_num_threads(min(5, os.cpu_count() or 2))
model = whisper.load_model(str(model_path), device='cpu')
# Vocabulary only. Never include personal project names or past utterances.
vocabulary = '贾维斯、Codex、工作区、工作台、3D 打印、米家、Mac mini、iPad。'
while True:
    header = sys.stdin.buffer.read(4)
    if len(header) != 4:
        break
    count, = struct.unpack('>I', header)
    if count < 2 or count > 46 * 32000 or count % 2:
        break
    pcm = sys.stdin.buffer.read(count)
    if len(pcm) != count:
        break
    try:
        signal = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768.0
        result = ''
        if np.max(np.abs(signal)) > .007:
            # Gentle normalization for iPhone microphones at arm's length.
            signal *= min(6.0, .9 / max(.02, float(np.max(np.abs(signal)))))
            with torch.inference_mode():
                out = model.transcribe(signal, language='zh', fp16=False,
                    temperature=0, condition_on_previous_text=False,
                    initial_prompt=vocabulary, verbose=None)
            result = ''.join(s['text'] for s in out['segments']
                             if s['no_speech_prob'] < .7 and s['avg_logprob'] > -1.25).strip()
            if result.replace(' ', '').strip('。') == vocabulary.replace(' ', '').strip('。'):
                result = ''
        print(json.dumps({'text': result}), flush=True)
    except Exception:
        print('{"error":true}', flush=True)
    finally:
        del pcm
