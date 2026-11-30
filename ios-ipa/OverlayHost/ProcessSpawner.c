#include "Bridging-Header.h"
#include <dlfcn.h>
#include <errno.h>
#include <signal.h>
#include <stddef.h>
#include <crt_externs.h>

typedef int (*posix_spawn_func_t)(
    pid_t * __restrict,
    const char * __restrict,
    const void *,
    const void *,
    char *const [],
    char *const []
);

int spawn_detached_daemon(const char *executable_path, pid_t *out_pid) {
    if (!executable_path || !out_pid) {
        return EINVAL;
    }

    posix_spawn_func_t spawn_fn = (posix_spawn_func_t)dlsym(RTLD_DEFAULT, "posix_spawn");
    if (!spawn_fn) {
        return ENOSYS;
    }

    char *const argv[] = { (char *)executable_path, NULL };
    char ***environ_ptr = _NSGetEnviron();
    char *const *envp = environ_ptr ? *environ_ptr : NULL;

    pid_t child_pid = 0;
    int rc = spawn_fn(&child_pid, executable_path, NULL, NULL, argv, envp);
    if (rc == 0) {
        *out_pid = child_pid;
    }
    return rc;
}

int is_process_alive(pid_t pid) {
    if (pid <= 0) {
        return 0;
    }
    if (kill(pid, 0) == 0) {
        return 1;
    }
    return (errno == EPERM) ? 1 : 0;
}
