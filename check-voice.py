"""Windows offline smoke test. Reads only generated ru1..ru12.wav in tools/synthetic."""
import array
import ctypes as c
import os
from pathlib import Path
import sys
import time
import wave

root = Path(__file__).resolve().parent
libs = root / 'tools' / 'official'
model = root / 'portable' / 'Data' / 'models' / 'gigaam-v4-e2e-rnnt-Q8_0.gguf'
sys.stdout.reconfigure(encoding="utf8")
dll_dir = os.add_dll_directory(str(libs))
dll = c.CDLL(str(libs / "transcribe.dll"))
ptr, string, integer = c.c_void_p, c.c_char_p, c.c_int
def api(name, result, *args):
    func = getattr(dll, 'transcribe_' + name)
    func.argtypes, func.restype = args, result
    return func
def check(status):
    if status:
        raise RuntimeError(api("status_string", string, integer)(status))
print("Version", api("version",string)())
check(api("init_backends",integer,string)(os.fsencode(libs)))
class Params(c.Structure):
    _fields_ = [('size',c.c_uint64),('backend',integer),('device',ptr),('no_mmap',c.c_bool),('metadata_only',c.c_bool)]
params=Params()
api('model_load_params_init',None,ptr)(c.byref(params))
assert params.size == c.sizeof(params)
if '--cpu' in sys.argv:
    params.backend=1
session = ptr()
check(api("open",integer,string,ptr,ptr,c.POINTER(ptr))(os.fsencode(model),c.byref(params),None,c.byref(session)))
try:
    for i in range(1,13):
        with wave.open(str(root / "tools" / "synthetic" / f"ru{i}.wav")) as w:
            assert (w.getframerate(),w.getsampwidth(),w.getnchannels()) == (16000,2,1)
            pcm = array.array('h', w.readframes(w.getnframes()))
        audio=(c.c_float * len(pcm))(*(n/32768.0 for n in pcm))
        started=time.monotonic()
        check(api("run",integer,ptr,ptr,integer,ptr)(session,audio,len(audio),None))
        text=api('full_text',string,ptr)(session).decode('utf8')
        if not text.strip():
            raise RuntimeError('empty transcript')
        print(i,round(len(pcm)/16000,2),round(time.monotonic()-started,3),text,flush=True)
finally:
    api("close",None,ptr)(session)

