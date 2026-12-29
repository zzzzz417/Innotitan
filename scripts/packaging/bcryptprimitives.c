// 只给构建镜像里的 wine 用，不进安装包：wine 8 缺的 bcryptprimitives.dll，转给 advapi32 的 RtlGenRandom。
#include <stddef.h>

int __stdcall SystemFunction036(void *buffer, unsigned long length);

__declspec(dllexport) int __stdcall ProcessPrng(unsigned char *buffer, size_t length) {
  return SystemFunction036(buffer, (unsigned long)length);
}
