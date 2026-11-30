#ifndef Bridging_Header_h
#define Bridging_Header_h

#include <sys/types.h>

/// Khởi chạy binary con bằng posix_spawn qua dlsym để tương thích mọi phiên bản iOS SDK.
/// Trả về 0 nếu thành công và ghi PID vào out_pid; ngược lại trả về mã lỗi errno.
int spawn_detached_daemon(const char *executable_path, pid_t *out_pid);

/// Kiểm tra tiến trình có còn tồn tại không (kill(pid, 0) == 0).
int is_process_alive(pid_t pid);

#endif
