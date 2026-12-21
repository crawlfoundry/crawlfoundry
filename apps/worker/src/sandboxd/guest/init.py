#!/usr/bin/python3 -ISB
"""PID 1 in the offline initramfs. Never run this as a host-side fallback."""
import ctypes
import json
import os
import re
import resource
import signal
import socket
import subprocess
import tempfile


def restrict():
    # Additional guest controls. The isolation boundary is the disposable VM.
    sec = ctypes.CDLL('libseccomp.so.2')
    sec.seccomp_init.restype = ctypes.c_void_p
    rule = ctypes.c_void_p(sec.seccomp_init(0))  # kill by default
    if not rule.value:
        raise RuntimeError()
    # CPython probes epoll_create1 when importing selectors, including via socket.
    # No socket/vsock, clone, ptrace, io_uring, mounts or device creation.
    for name in b"""
        read write close close_range dup dup2 dup3 access openat newfstatat fstat statx
        readlink readlinkat pread64 lseek getdents64 fcntl ioctl epoll_create1
        mmap mprotect munmap mremap madvise brk arch_prctl
        execve getrandom getcwd getuid geteuid getgid getegid getpid gettid
        rt_sigaction rt_sigprocmask rt_sigreturn sigaltstack clock_gettime
        clock_nanosleep prlimit64 futex set_tid_address set_robust_list rseq
        uname sysinfo sched_getaffinity exit exit_group
    """.split():
        number = sec.seccomp_syscall_resolve_name(name)
        if number < 0 or sec.seccomp_rule_add(rule, 0x7fff0000, number, 0):
            raise RuntimeError()
    for kind, limit in ((resource.RLIMIT_CPU, 3), (resource.RLIMIT_AS, 128 << 20),
                        (resource.RLIMIT_NPROC, 1), (resource.RLIMIT_NOFILE, 16),
                        (resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, 8193)):
        resource.setrlimit(kind, (limit, limit))
    os.setgroups([])
    os.setgid(65534)
    os.setuid(65534)
    if ctypes.CDLL(None).prctl(38, 1, 0, 0, 0) or sec.seccomp_load(rule):
        raise RuntimeError()


def stage(files):
    # Only the trusted PID 1 writes these regular files into the fresh RAM root.
    # No archive extraction, symlink, executable bit, mount or parent traversal.
    if not isinstance(files, list) or not 1 <= len(files) <= 16:
        raise ValueError()
    os.mkdir('/source', 0o755)
    total = 0
    for file in files:
        if (set(file) != {'path', 'content', 'mode', 'type'} or
                file['mode'] != '100644' or file['type'] != 'blob'):
            raise ValueError()
        name = file['path']
        data = file['content'].encode('utf-8')
        total += len(data)
        if (len(name) > 240 or '..' in name or not re.fullmatch(
                r'(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}/){0,7}[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}\.(?:html?|css|m?js|jsx|tsx?|mdx?|vue|svelte|astro|txt)', name)
                or len(data) > 16384 or total > 65536 or b'\0' in data):
            raise ValueError()
        path = '/source/' + name
        os.makedirs(os.path.dirname(path), mode=0o755, exist_ok=True)
        with open(path, 'xb') as handle:
            handle.write(data)
        os.chmod(path, 0o444)


def run(program, repository):
    with tempfile.TemporaryFile(dir='/tmp') as out:
        try:
            result = subprocess.run(
                ['/usr/bin/python3', '-I', '-S', '-B', '-'], env={}, cwd='/tmp',
                input=program, stdout=out, stderr=subprocess.DEVNULL,
                close_fds=True, preexec_fn=restrict, timeout=5, check=False,
            )
        except subprocess.TimeoutExpired:
            return {'status': 'timeout'}
        out.seek(0)
        output = out.read(8193)
        if len(output) > 8192:
            return {'status': 'limit'}
        if result.returncode:
            return {'status': 'failed'}
        if repository:
            output = output.strip()
            if output not in (b'pass', b'fail'):
                return {'status': 'failed'}
        try:
            return {'status': 'ok', 'output': output.decode('utf-8')}
        except UnicodeDecodeError:
            return {'status': 'failed'}


def main():
    if os.getpid() != 1 or os.getuid() != 0:
        raise RuntimeError()
    with socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM) as server:
        server.bind((socket.VMADDR_CID_ANY, 5200))
        server.listen(1)
        conn, _ = server.accept()
    with conn:
        conn.settimeout(3)
        packet = conn.makefile('rb').readline(262145)
        if not packet.endswith(b'\n') or len(packet) > 262144:
            raise ValueError()
        request = json.loads(packet)
        if set(request) not in ({'v', 'program'}, {'v', 'program', 'files'}) or request['v'] != 1:
            raise ValueError()
        program = request['program'].encode('utf-8')
        if not 0 < len(program) <= 16384 or b'\0' in program:
            raise ValueError()
        if 'files' in request:
            stage(request['files'])
        response = json.dumps(run(program, 'files' in request), ensure_ascii=False).encode('utf-8')
        conn.sendall(response + b'\n')
    signal.pause()  # sandboxd tears down the entire VM after reading the reply.


if __name__ == '__main__':
    try:
        main()
    except Exception:
        os._exit(1)
