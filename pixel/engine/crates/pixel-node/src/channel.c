#include <stdint.h>
#include <string.h>
#ifdef __APPLE__
#include <IOSurface/IOSurface.h>
#include <mach/mach.h>
#include <servers/bootstrap.h>

typedef struct {
    mach_msg_header_t header;
    mach_msg_body_t body;
    mach_msg_port_descriptor_t surface;
} Frame;

int channel_open(const char *name, uint32_t *ports) {
    mach_port_t port;
    if (mach_port_allocate(mach_task_self(), MACH_PORT_RIGHT_RECEIVE, &port)) return -1;
    if (mach_port_insert_right(mach_task_self(), port, port, MACH_MSG_TYPE_MAKE_SEND) ||
        bootstrap_register(bootstrap_port, (char *)name, port)) {
        mach_port_destroy(mach_task_self(), port);
        return -1;
    }
    ports[0] = port;
    ports[1] = 0;
    return 0;
}

void channel_close(uint32_t port) {
    mach_port_destroy(mach_task_self(), port);
}

int channel_send(const char *name, uintptr_t handle) {
    mach_port_t port;
    if (bootstrap_look_up(bootstrap_port, (char *)name, &port)) return -1;
    Frame frame = {0};
    frame.header.msgh_bits = MACH_MSGH_BITS_COMPLEX | MACH_MSGH_BITS(MACH_MSG_TYPE_MOVE_SEND, 0);
    frame.header.msgh_remote_port = port;
    frame.body.msgh_descriptor_count = 1;
    frame.surface.name = IOSurfaceCreateMachPort((IOSurfaceRef)handle);
    frame.surface.disposition = MACH_MSG_TYPE_MOVE_SEND;
    frame.surface.type = MACH_MSG_PORT_DESCRIPTOR;
    int status = mach_msg(&frame.header, MACH_SEND_MSG | MACH_SEND_TIMEOUT,
                          sizeof(frame), 0, MACH_PORT_NULL, 0, MACH_PORT_NULL);
    if (status) mach_msg_destroy(&frame.header);
    return status;
}

uintptr_t channel_receive(uint32_t port) {
    struct { Frame frame; mach_msg_max_trailer_t trailer; } buffer = {0};
    if (mach_msg(&buffer.frame.header, MACH_RCV_MSG | MACH_RCV_TIMEOUT, 0,
                 sizeof(buffer), port, 0, MACH_PORT_NULL)) return 0;
    Frame *frame = &buffer.frame;
    IOSurfaceRef surface = NULL;
    if (frame->header.msgh_size == sizeof(Frame) && frame->body.msgh_descriptor_count == 1 &&
        frame->surface.type == MACH_MSG_PORT_DESCRIPTOR)
        surface = IOSurfaceLookupFromMachPort(frame->surface.name);
    mach_msg_destroy(&frame->header);
    return (uintptr_t)surface;
}

void channel_release(uintptr_t handle) {
    CFRelease((IOSurfaceRef)handle);
}
#else
#include <sys/socket.h>
#include <unistd.h>

int channel_open(const char *name, uint32_t *ports) {
    return socketpair(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0, (int *)ports);
}

void channel_close(uint32_t port) {
    close(port);
}

static int transfer(int socket, int fd) {
    char byte = 0;
    struct iovec payload = { &byte, 1 };
    union { struct cmsghdr align; char bytes[CMSG_SPACE(sizeof(int))]; } control = {0};
    struct msghdr message = {
        .msg_iov = &payload, .msg_iovlen = 1,
        .msg_control = control.bytes, .msg_controllen = sizeof(control)
    };
    struct cmsghdr *c = CMSG_FIRSTHDR(&message);
    if (fd >= 0) {
        c->cmsg_level = SOL_SOCKET;
        c->cmsg_type = SCM_RIGHTS;
        c->cmsg_len = CMSG_LEN(sizeof(int));
        memcpy(CMSG_DATA(c), &fd, sizeof(fd));
        return sendmsg(socket, &message, MSG_NOSIGNAL) == 1 ? 0 : -1;
    }
    if (recvmsg(socket, &message, MSG_CMSG_CLOEXEC) != 1 ||
        c->cmsg_level != SOL_SOCKET || c->cmsg_type != SCM_RIGHTS ||
        c->cmsg_len != CMSG_LEN(sizeof(int))) return 0;
    memcpy(&fd, CMSG_DATA(c), sizeof(fd));
    return fd;
}

int channel_send(const char *name, uintptr_t handle) {
    return transfer(4, handle);
}

uintptr_t channel_receive(uint32_t port) {
    return transfer(port, -1);
}

void channel_release(uintptr_t handle) {
    close(handle);
}
#endif
