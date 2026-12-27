// Compute-only Vulkan ICD for Kiln. Host-coherent allocations live inside
// Linux. Each synchronous queue dispatch snapshots the active descriptors
// and writes the returned contents back before the next command runs.
#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
#include <vulkan/vk_icd.h>

#define MAX_BYTES (8u << 20)
#define AS(type, h) ((struct type *)(uintptr_t)(h))
#define HANDLE(type, p) ((Vk##type)(uintptr_t)(p))
#define NEW(type, var)                                                                             \
  struct type *var = calloc(1, sizeof(struct type));                                               \
  if (!var)                                                                                        \
  return VK_ERROR_OUT_OF_HOST_MEMORY
#define DISPATCHABLE(type, var)                                                                    \
  NEW(type, var);                                                                                  \
  set_loader_magic_value(var)
struct VkPhysicalDevice_T {
  VK_LOADER_DATA base;
  char name[128];
};
struct VkInstance_T {
  VK_LOADER_DATA base;
  struct VkPhysicalDevice_T physical;
};
struct VkQueue_T {
  VK_LOADER_DATA base;
};
struct VkDevice_T {
  VK_LOADER_DATA base;
  struct VkQueue_T queue;
};
struct memory {
  size_t size;
  unsigned char data[];
};
struct buffer {
  size_t size;
  unsigned char *data;
};
struct shader {
  uint32_t size;
  uint8_t code[];
};
struct binding {
  struct buffer *buffer;
  uint32_t offset, bits;
};
struct set {
  struct binding bindings[8];
  struct set *next;
};
struct pool {
  struct set *head;
};
struct command {
  struct shader *shader;
  struct set *set;
  uint32_t groups[3];
  struct command *next;
};
struct VkCommandBuffer_T {
  VK_LOADER_DATA base;
  struct command current, *head, **tail;
  int invalid;
  struct VkCommandBuffer_T *next;
};
struct command_pool {
  VkCommandBuffer head;
};

static int io(int fd, void *ptr, size_t len, int tx) {
  uint8_t *p = ptr;
  while (len) {
    ssize_t n = tx ? send(fd, p, len, MSG_NOSIGNAL) : read(fd, p, len);
    if (n < 0 && errno == EINTR)
      continue;
    if (n <= 0)
      return 0;
    len -= n;
    p += n;
  }
  return 1;
}
static VkResult execute(struct command *cmd, char *name) {
  struct {
    uint16_t family, reserved;
    uint32_t port, cid, pad;
  } addr = {AF_VSOCK, 0, 4282, 2, 0};
  uint32_t header[12] = {0}, failed;
  unsigned char *data[8] = {0};
  if (cmd) {
    header[0] = cmd->shader->size;
    memcpy(header + 1, cmd->groups, 12);
    size_t total = 0;
    if (cmd->set)
      for (int i = 0; i < 8; i++) {
        struct binding b = cmd->set->bindings[i];
        if (!b.buffer)
          continue;
        size_t n = b.bits & 0x7fffffff;
        if (!b.buffer->data || b.offset > b.buffer->size || n > b.buffer->size - b.offset ||
            n > MAX_BYTES - total)
          return VK_ERROR_DEVICE_LOST;
        total += n;
        header[i + 4] = b.bits;
        data[i] = b.buffer->data + b.offset;
      }
  }
  int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0)
    return VK_ERROR_INITIALIZATION_FAILED;
  int ok = !connect(fd, (struct sockaddr *)&addr, sizeof addr) && io(fd, header, sizeof header, 1);
  if (cmd && ok)
    ok = io(fd, cmd->shader->code, header[0], 1);
  for (int i = 0; i < 8 && ok; i++)
    ok = io(fd, data[i], header[i + 4] & 0x7fffffff, 1);
  if (ok)
    ok = io(fd, &failed, 4, 0) && !failed;
  if (ok && name)
    ok = io(fd, name, 128, 0);
  for (int i = 0; i < 8 && ok; i++)
    ok = io(fd, data[i], header[i + 4] & 0x7fffffff, 0);
  close(fd);
  return ok ? VK_SUCCESS : VK_ERROR_DEVICE_LOST;
}
VkResult vkEnumerateInstanceVersion(uint32_t *version) {
  *version = VK_API_VERSION_1_0;
  return VK_SUCCESS;
}
VkResult vkEnumerateInstanceLayerProperties(uint32_t *n, VkLayerProperties *p) {
  *n = 0;
  return VK_SUCCESS;
}
VkResult vkEnumerateInstanceExtensionProperties(const char *layer, uint32_t *n,
                                                VkExtensionProperties *p) {
  *n = 0;
  return layer ? VK_ERROR_LAYER_NOT_PRESENT : VK_SUCCESS;
}
VkResult vkEnumerateDeviceExtensionProperties(VkPhysicalDevice d, const char *layer, uint32_t *n,
                                              VkExtensionProperties *p) {
  return vkEnumerateInstanceExtensionProperties(layer, n, p);
}
VkResult vkEnumerateDeviceLayerProperties(VkPhysicalDevice d, uint32_t *n, VkLayerProperties *p) {
  *n = 0;
  return VK_SUCCESS;
}
VkResult vkCreateInstance(const VkInstanceCreateInfo *info, const VkAllocationCallbacks *alloc,
                          VkInstance *out) {
  if (info->enabledExtensionCount)
    return VK_ERROR_EXTENSION_NOT_PRESENT;
  DISPATCHABLE(VkInstance_T, i);
  set_loader_magic_value(&i->physical);
  if (execute(NULL, i->physical.name)) {
    free(i);
    return VK_ERROR_INCOMPATIBLE_DRIVER;
  }
  *out = i;
  return VK_SUCCESS;
}
void vkDestroyInstance(VkInstance i, const VkAllocationCallbacks *alloc) { free(i); }
VkResult vkEnumeratePhysicalDevices(VkInstance i, uint32_t *n, VkPhysicalDevice *out) {
  if (out && !*n)
    return VK_INCOMPLETE;
  *n = 1;
  if (out)
    *out = &i->physical;
  return VK_SUCCESS;
}
void vkGetPhysicalDeviceProperties(VkPhysicalDevice d, VkPhysicalDeviceProperties *p) {
  *p = (VkPhysicalDeviceProperties){.apiVersion = VK_API_VERSION_1_0,
                                    .driverVersion = 1,
                                    .deviceType = VK_PHYSICAL_DEVICE_TYPE_VIRTUAL_GPU,
                                    .limits = {.maxComputeWorkGroupCount = {65535, 65535, 65535},
                                               .maxComputeWorkGroupSize = {256, 256, 64},
                                               .maxComputeWorkGroupInvocations = 256,
                                               .maxComputeSharedMemorySize = 16384,
                                               .maxBoundDescriptorSets = 1,
                                               .maxStorageBufferRange = MAX_BYTES,
                                               .maxUniformBufferRange = 65536,
                                               .maxMemoryAllocationCount = 4096,
                                               .maxPerStageDescriptorStorageBuffers = 8,
                                               .maxDescriptorSetStorageBuffers = 8,
                                               .maxPerStageDescriptorUniformBuffers = 8,
                                               .maxDescriptorSetUniformBuffers = 8,
                                               .nonCoherentAtomSize = 4,
                                               .minStorageBufferOffsetAlignment = 4,
                                               .minUniformBufferOffsetAlignment = 4,
                                               .bufferImageGranularity = 1,
                                               .minMemoryMapAlignment = 8}};
  memcpy(p->deviceName, d->name, 128);
}
void vkGetPhysicalDeviceFeatures(VkPhysicalDevice d, VkPhysicalDeviceFeatures *p) {
  memset(p, 0, sizeof *p);
}
void vkGetPhysicalDeviceFormatProperties(VkPhysicalDevice d, VkFormat f, VkFormatProperties *p) {
  memset(p, 0, sizeof *p);
}
VkResult vkGetPhysicalDeviceImageFormatProperties(VkPhysicalDevice d, VkFormat f, VkImageType t,
                                                  VkImageTiling til, VkImageUsageFlags u,
                                                  VkImageCreateFlags fl,
                                                  VkImageFormatProperties *p) {
  memset(p, 0, sizeof *p);
  return VK_ERROR_FORMAT_NOT_SUPPORTED;
}
void vkGetPhysicalDeviceSparseImageFormatProperties(VkPhysicalDevice d, VkFormat f, VkImageType t,
                                                    VkSampleCountFlagBits s, VkImageUsageFlags u,
                                                    VkImageTiling til, uint32_t *n,
                                                    VkSparseImageFormatProperties *p) {
  *n = 0;
}
void vkGetPhysicalDeviceQueueFamilyProperties(VkPhysicalDevice d, uint32_t *n,
                                              VkQueueFamilyProperties *p) {
  if (!p)
    *n = 1;
  else if (*n) {
    *n = 1;
    *p = (VkQueueFamilyProperties){.queueFlags = VK_QUEUE_COMPUTE_BIT,
                                   .queueCount = 1,
                                   .minImageTransferGranularity = {1, 1, 1}};
  }
}
void vkGetPhysicalDeviceMemoryProperties(VkPhysicalDevice d, VkPhysicalDeviceMemoryProperties *p) {
  *p = (VkPhysicalDeviceMemoryProperties){
      .memoryTypeCount = 1,
      .memoryHeapCount = 1,
      .memoryTypes = {{VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT |
                           VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT,
                       0}},
      .memoryHeaps = {{MAX_BYTES, VK_MEMORY_HEAP_DEVICE_LOCAL_BIT}}};
}
VkResult vkCreateDevice(VkPhysicalDevice physical, const VkDeviceCreateInfo *info,
                        const VkAllocationCallbacks *alloc, VkDevice *out) {
  if (info->enabledExtensionCount)
    return VK_ERROR_EXTENSION_NOT_PRESENT;
  if (info->queueCreateInfoCount != 1 || info->pQueueCreateInfos[0].queueFamilyIndex ||
      info->pQueueCreateInfos[0].queueCount != 1)
    return VK_ERROR_INITIALIZATION_FAILED;
  DISPATCHABLE(VkDevice_T, d);
  set_loader_magic_value(&d->queue);
  *out = d;
  return VK_SUCCESS;
}
void vkDestroyDevice(VkDevice d, const VkAllocationCallbacks *a) { free(d); }
void vkGetDeviceQueue(VkDevice d, uint32_t family, uint32_t index, VkQueue *q) { *q = &d->queue; }
VkResult vkQueueWaitIdle(VkQueue q) { return VK_SUCCESS; }
VkResult vkDeviceWaitIdle(VkDevice d) { return VK_SUCCESS; }
VkResult vkAllocateMemory(VkDevice d, const VkMemoryAllocateInfo *info,
                          const VkAllocationCallbacks *a, VkDeviceMemory *out) {
  if (info->memoryTypeIndex || info->allocationSize > MAX_BYTES)
    return VK_ERROR_OUT_OF_DEVICE_MEMORY;
  struct memory *m = calloc(1, sizeof *m + info->allocationSize);
  if (!m)
    return VK_ERROR_OUT_OF_HOST_MEMORY;
  m->size = info->allocationSize;
  *out = HANDLE(DeviceMemory, m);
  return VK_SUCCESS;
}
void vkFreeMemory(VkDevice d, VkDeviceMemory m, const VkAllocationCallbacks *a) {
  free(AS(memory, m));
}
VkResult vkMapMemory(VkDevice d, VkDeviceMemory h, VkDeviceSize offset, VkDeviceSize size,
                     VkMemoryMapFlags flags, void **out) {
  struct memory *m = AS(memory, h);
  if (offset > m->size || (size != VK_WHOLE_SIZE && size > m->size - offset))
    return VK_ERROR_MEMORY_MAP_FAILED;
  *out = m->data + offset;
  return VK_SUCCESS;
}
void vkUnmapMemory(VkDevice d, VkDeviceMemory h) {}
VkResult vkFlushMappedMemoryRanges(VkDevice d, uint32_t n, const VkMappedMemoryRange *ranges) {
  return VK_SUCCESS;
}
VkResult vkInvalidateMappedMemoryRanges(VkDevice d, uint32_t n, const VkMappedMemoryRange *ranges) {
  return VK_SUCCESS;
}
VkResult vkCreateBuffer(VkDevice d, const VkBufferCreateInfo *info, const VkAllocationCallbacks *a,
                        VkBuffer *out) {
  if (info->size > MAX_BYTES)
    return VK_ERROR_OUT_OF_DEVICE_MEMORY;
  NEW(buffer, b);
  b->size = info->size;
  *out = HANDLE(Buffer, b);
  return VK_SUCCESS;
}
void vkDestroyBuffer(VkDevice d, VkBuffer h, const VkAllocationCallbacks *a) {
  free(AS(buffer, h));
}
void vkGetBufferMemoryRequirements(VkDevice d, VkBuffer h, VkMemoryRequirements *out) {
  *out = (VkMemoryRequirements){.size = AS(buffer, h)->size, .alignment = 4, .memoryTypeBits = 1};
}
VkResult vkBindBufferMemory(VkDevice d, VkBuffer h, VkDeviceMemory mem, VkDeviceSize offset) {
  struct buffer *b = AS(buffer, h);
  struct memory *m = AS(memory, mem);
  if (offset > m->size || b->size > m->size - offset)
    return VK_ERROR_OUT_OF_DEVICE_MEMORY;
  b->data = m->data + offset;
  return VK_SUCCESS;
}
VkResult vkCreateShaderModule(VkDevice d, const VkShaderModuleCreateInfo *info,
                              const VkAllocationCallbacks *a, VkShaderModule *out) {
  if (info->codeSize < 20 || info->codeSize > (1 << 20) || info->codeSize % 4 ||
      info->pCode[0] != 0x07230203)
    return VK_ERROR_INVALID_SHADER_NV;
  struct shader *s = malloc(sizeof *s + info->codeSize);
  if (!s)
    return VK_ERROR_OUT_OF_HOST_MEMORY;
  s->size = info->codeSize;
  memcpy(s->code, info->pCode, s->size);
  *out = HANDLE(ShaderModule, s);
  return VK_SUCCESS;
}
void vkDestroyShaderModule(VkDevice d, VkShaderModule h, const VkAllocationCallbacks *a) {
  free(AS(shader, h));
}
VkResult vkCreateComputePipelines(VkDevice d, VkPipelineCache cache, uint32_t n,
                                  const VkComputePipelineCreateInfo *info,
                                  const VkAllocationCallbacks *a, VkPipeline *out) {
  memset(out, 0, n * sizeof *out);
  for (uint32_t i = 0; i < n; i++) {
    const VkPipelineShaderStageCreateInfo *stage = &info[i].stage;
    if (stage->stage != VK_SHADER_STAGE_COMPUTE_BIT || strcmp(stage->pName, "main") ||
        stage->pSpecializationInfo)
      return VK_ERROR_FEATURE_NOT_PRESENT;
    struct shader *s = AS(shader, stage->module);
    size_t bytes = sizeof *s + s->size;
    void *p = malloc(bytes);
    if (!p)
      return VK_ERROR_OUT_OF_HOST_MEMORY;
    memcpy(p, s, bytes);
    out[i] = HANDLE(Pipeline, p);
  }
  return VK_SUCCESS;
}
void vkDestroyPipeline(VkDevice d, VkPipeline p, const VkAllocationCallbacks *a) {
  free(AS(shader, p));
}
VkResult vkCreatePipelineLayout(VkDevice d, const VkPipelineLayoutCreateInfo *info,
                                const VkAllocationCallbacks *a, VkPipelineLayout *out) {
  if (info->setLayoutCount > 1 || info->pushConstantRangeCount)
    return VK_ERROR_FEATURE_NOT_PRESENT;
  *out = HANDLE(PipelineLayout, malloc(1));
  return *out ? VK_SUCCESS : VK_ERROR_OUT_OF_HOST_MEMORY;
}
void vkDestroyPipelineLayout(VkDevice d, VkPipelineLayout p, const VkAllocationCallbacks *a) {
  free((void *)(uintptr_t)p);
}
VkResult vkCreateDescriptorSetLayout(VkDevice d, const VkDescriptorSetLayoutCreateInfo *info,
                                     const VkAllocationCallbacks *a, VkDescriptorSetLayout *out) {
  for (uint32_t i = 0; i < info->bindingCount; i++) {
    VkDescriptorSetLayoutBinding b = info->pBindings[i];
    if (b.binding >= 8 || b.descriptorCount != 1 ||
        (b.descriptorType != VK_DESCRIPTOR_TYPE_STORAGE_BUFFER &&
         b.descriptorType != VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER))
      return VK_ERROR_FEATURE_NOT_PRESENT;
  }
  *out = HANDLE(DescriptorSetLayout, malloc(1));
  return *out ? VK_SUCCESS : VK_ERROR_OUT_OF_HOST_MEMORY;
}
void vkDestroyDescriptorSetLayout(VkDevice d, VkDescriptorSetLayout h,
                                  const VkAllocationCallbacks *a) {
  free((void *)(uintptr_t)h);
}
VkResult vkCreateDescriptorPool(VkDevice d, const VkDescriptorPoolCreateInfo *info,
                                const VkAllocationCallbacks *a, VkDescriptorPool *out) {
  NEW(pool, p);
  *out = HANDLE(DescriptorPool, p);
  return VK_SUCCESS;
}
VkResult vkResetDescriptorPool(VkDevice d, VkDescriptorPool h, VkDescriptorPoolResetFlags flags) {
  struct pool *p = AS(pool, h);
  while (p->head) {
    struct set *s = p->head;
    p->head = s->next;
    free(s);
  }
  return VK_SUCCESS;
}
void vkDestroyDescriptorPool(VkDevice d, VkDescriptorPool h, const VkAllocationCallbacks *a) {
  if (h) {
    vkResetDescriptorPool(d, h, 0);
    free(AS(pool, h));
  }
}
VkResult vkAllocateDescriptorSets(VkDevice d, const VkDescriptorSetAllocateInfo *info,
                                  VkDescriptorSet *out) {
  struct pool *p = AS(pool, info->descriptorPool);
  for (uint32_t i = 0; i < info->descriptorSetCount; i++) {
    NEW(set, s);
    s->next = p->head;
    p->head = s;
    out[i] = HANDLE(DescriptorSet, s);
  }
  return VK_SUCCESS;
}
void vkUpdateDescriptorSets(VkDevice d, uint32_t n, const VkWriteDescriptorSet *writes,
                            uint32_t copies, const VkCopyDescriptorSet *cp) {
  for (uint32_t i = 0; i < n; i++) {
    const VkWriteDescriptorSet *w = writes + i;
    if (w->dstBinding >= 8 || w->descriptorCount != 1 || !w->pBufferInfo)
      continue;
    VkDescriptorBufferInfo info = *w->pBufferInfo;
    struct buffer *b = AS(buffer, info.buffer);
    if (info.offset > b->size)
      continue;
    VkDeviceSize size = info.range == VK_WHOLE_SIZE ? b->size - info.offset : info.range;
    if (size > b->size - info.offset)
      continue;
    AS(set, w->dstSet)->bindings[w->dstBinding] = (struct binding){
        b, info.offset,
        (uint32_t)size |
            (w->descriptorType == VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER ? 0x80000000u : 0)};
  }
  for (uint32_t i = 0; i < copies; i++)
    if (cp[i].srcBinding < 8 && cp[i].dstBinding < 8)
      AS(set, cp[i].dstSet)->bindings[cp[i].dstBinding] =
          AS(set, cp[i].srcSet)->bindings[cp[i].srcBinding];
}
VkResult vkCreateCommandPool(VkDevice d, const VkCommandPoolCreateInfo *info,
                             const VkAllocationCallbacks *a, VkCommandPool *out) {
  NEW(command_pool, p);
  *out = HANDLE(CommandPool, p);
  return VK_SUCCESS;
}
VkResult vkResetCommandBuffer(VkCommandBuffer c, VkCommandBufferResetFlags flags) {
  while (c->head) {
    struct command *it = c->head;
    c->head = it->next;
    free(it);
  }
  c->invalid = 0;
  c->current = (struct command){0};
  c->tail = &c->head;
  return VK_SUCCESS;
}
void vkFreeCommandBuffers(VkDevice d, VkCommandPool h, uint32_t n, const VkCommandBuffer *buffers) {
  for (uint32_t i = 0; i < n; i++) {
    VkCommandBuffer *p = &AS(command_pool, h)->head;
    while (*p && *p != buffers[i])
      p = &(*p)->next;
    if (*p) {
      VkCommandBuffer c = *p;
      *p = c->next;
      vkResetCommandBuffer(c, 0);
      free(c);
    }
  }
}
void vkDestroyCommandPool(VkDevice d, VkCommandPool h, const VkAllocationCallbacks *a) {
  if (!h)
    return;
  struct command_pool *p = AS(command_pool, h);
  while (p->head)
    vkFreeCommandBuffers(d, h, 1, &p->head);
  free(p);
}
VkResult vkResetCommandPool(VkDevice d, VkCommandPool h, VkCommandPoolResetFlags flags) {
  for (VkCommandBuffer c = AS(command_pool, h)->head; c; c = c->next)
    vkResetCommandBuffer(c, 0);
  return VK_SUCCESS;
}
VkResult vkAllocateCommandBuffers(VkDevice d, const VkCommandBufferAllocateInfo *info,
                                  VkCommandBuffer *out) {
  if (info->level != VK_COMMAND_BUFFER_LEVEL_PRIMARY)
    return VK_ERROR_FEATURE_NOT_PRESENT;
  struct command_pool *p = AS(command_pool, info->commandPool);
  for (uint32_t i = 0; i < info->commandBufferCount; i++) {
    DISPATCHABLE(VkCommandBuffer_T, c);
    c->next = p->head;
    p->head = c;
    out[i] = c;
  }
  return VK_SUCCESS;
}
VkResult vkBeginCommandBuffer(VkCommandBuffer c, const VkCommandBufferBeginInfo *info) {
  return vkResetCommandBuffer(c, 0);
}
VkResult vkEndCommandBuffer(VkCommandBuffer c) {
  return c->invalid ? VK_ERROR_INITIALIZATION_FAILED : VK_SUCCESS;
}
void vkCmdBindPipeline(VkCommandBuffer c, VkPipelineBindPoint point, VkPipeline p) {
  if (point != VK_PIPELINE_BIND_POINT_COMPUTE)
    c->invalid = 1;
  c->current.shader = AS(shader, p);
}
void vkCmdBindDescriptorSets(VkCommandBuffer c, VkPipelineBindPoint point, VkPipelineLayout layout,
                             uint32_t first, uint32_t count, const VkDescriptorSet *sets,
                             uint32_t dynamicCount, const uint32_t *offsets) {
  if (point != VK_PIPELINE_BIND_POINT_COMPUTE || first || count != 1 || dynamicCount) {
    c->invalid = 1;
    return;
  }
  c->current.set = AS(set, *sets);
}
// Dispatches finish and copy back to coherent memory in submission order.
void vkCmdPipelineBarrier(VkCommandBuffer c, VkPipelineStageFlags src, VkPipelineStageFlags dst,
                          VkDependencyFlags flags, uint32_t n, const VkMemoryBarrier *mem,
                          uint32_t nb, const VkBufferMemoryBarrier *buf, uint32_t ni,
                          const VkImageMemoryBarrier *images) {
  if (ni)
    c->invalid = 1;
}
void vkCmdDispatch(VkCommandBuffer c, uint32_t x, uint32_t y, uint32_t z) {
  if (!x || !y || !z)
    return;
  if (!c->current.shader || x > 65535 || y > 65535 || z > 65535 || (uint64_t)x * y * z > 65536) {
    c->invalid = 1;
    return;
  }
  struct command *cmd = malloc(sizeof *cmd);
  if (!cmd) {
    c->invalid = 1;
    return;
  }
  *cmd = c->current;
  cmd->groups[0] = x;
  cmd->groups[1] = y;
  cmd->groups[2] = z;
  *c->tail = cmd;
  c->tail = &cmd->next;
}
VkResult vkCreateFence(VkDevice d, const VkFenceCreateInfo *info, const VkAllocationCallbacks *a,
                       VkFence *out) {
  int *p = malloc(sizeof *p);
  if (!p)
    return VK_ERROR_OUT_OF_HOST_MEMORY;
  *p = !!(info->flags & VK_FENCE_CREATE_SIGNALED_BIT);
  *out = HANDLE(Fence, p);
  return VK_SUCCESS;
}
void vkDestroyFence(VkDevice d, VkFence f, const VkAllocationCallbacks *a) {
  free((void *)(uintptr_t)f);
}
VkResult vkResetFences(VkDevice d, uint32_t n, const VkFence *f) {
  for (uint32_t i = 0; i < n; i++)
    *(int *)(uintptr_t)f[i] = 0;
  return VK_SUCCESS;
}
VkResult vkGetFenceStatus(VkDevice d, VkFence f) {
  return *(int *)(uintptr_t)f ? VK_SUCCESS : VK_NOT_READY;
}
VkResult vkWaitForFences(VkDevice d, uint32_t n, const VkFence *f, VkBool32 all, uint64_t timeout) {
  uint32_t count = 0;
  for (uint32_t i = 0; i < n; i++)
    count += vkGetFenceStatus(d, f[i]) == VK_SUCCESS;
  return (all ? count == n : !!count) ? VK_SUCCESS : VK_TIMEOUT;
}
VkResult vkQueueSubmit(VkQueue q, uint32_t n, const VkSubmitInfo *sub, VkFence fence) {
  for (uint32_t i = 0; i < n; i++) {
    if (sub[i].waitSemaphoreCount || sub[i].signalSemaphoreCount)
      return VK_ERROR_FEATURE_NOT_PRESENT;
    for (uint32_t j = 0; j < sub[i].commandBufferCount; j++)
      for (struct command *cmd = sub[i].pCommandBuffers[j]->head; cmd; cmd = cmd->next) {
        VkResult r = execute(cmd, NULL);
        if (r)
          return r;
      }
  }
  if (fence)
    *(int *)(uintptr_t)fence = 1;
  return VK_SUCCESS;
}
VkResult vk_icdNegotiateLoaderICDInterfaceVersion(uint32_t *v) {
  if (*v > 5)
    *v = 5;
  return VK_SUCCESS;
}
PFN_vkVoidFunction vkGetInstanceProcAddr(VkInstance i, const char *name) {
#define PROC(x)                                                                                    \
  if (!strcmp(name, #x))                                                                           \
    return (PFN_vkVoidFunction)x;
#include "vk-procs.h"
  return NULL;
}
PFN_vkVoidFunction vk_icdGetInstanceProcAddr(VkInstance i, const char *name) {
  return vkGetInstanceProcAddr(i, name);
}
PFN_vkVoidFunction vkGetDeviceProcAddr(VkDevice d, const char *name) {
  return vkGetInstanceProcAddr(NULL, name);
}
PFN_vkVoidFunction vk_icdGetPhysicalDeviceProcAddr(VkInstance i, const char *name) { return NULL; }
