#pragma once
#include "arm64.h"
#include <stdbool.h>
#include <stdint.h>
#define PAGE 4096ull
#define TOP (1ull << 48)
#define DOWN(v) ((v) & ~(PAGE - 1))
#define UP(v) DOWN((v) + PAGE - 1)
enum { R = 1, W = 2, X = 4, ANON_PAGE = 16 };
bool start_paging(void);
bool flush_pages(void);
u64 find_gap(u64 start, u64 length);
bool reserve_pages(u64 base, u64 len);
bool map_pages(u64 base, u64 len, unsigned prot);
bool protect_pages(u64 base, u64 len, unsigned prot);
int advise_pages(u64 base, u64 len, int advice);
int unmap_pages(u64 base, u64 len);
bool copyin(void *dst, u64 src, size_t n);
bool copyout(u64 dst, const void *src, size_t n);
char *readpath(char *dst, u64 src);

int shared_pages(u64,u64,unsigned,int,u64);
bool private_file_pages(u64,u64,unsigned,int,u64);

u32 code_version(u64 addr);
