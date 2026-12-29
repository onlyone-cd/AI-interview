"""Local preview only. Decode one 16 kHz WAV from stdin without saving it."""
from pathlib import Path
import io
import os
import json
import sys
import wave

root = Path(__file__).resolve().parents[1] / ".tmp-test" / "voice-demo"
sys.path.insert(0, str(root / "lib"))
from vosk import Model, KaldiRecognizer, SetLogLevel

SetLogLevel(-1)
os.chdir(root)
model = Model("vosk-model-small-cn-0.22")
if "--check" in sys.argv:
    sys.exit(0)

with wave.open(io.BytesIO(sys.stdin.buffer.read()), "rb") as audio:
    if audio.getparams()[:3] != (1, 2, 16000):
        raise ValueError("Expected mono PCM16 at 16000 Hz")
    recognizer = KaldiRecognizer(model, 16000)
    words = []
    while chunk := audio.readframes(4000):
        if recognizer.AcceptWaveform(chunk):
            words.append(json.loads(recognizer.Result())["text"])
    words.append(json.loads(recognizer.FinalResult())["text"])
    print(json.dumps({"text": "".join(words).replace(" ", "")}))
