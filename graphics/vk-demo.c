// Compile vector.comp with glslangValidator -V --vn vector_code -o vector.h.
#include <stdint.h>
#include "vector.h"
#include <stdio.h>
#include <stdlib.h>
#include <vulkan/vulkan.h>
#define CHECK(expr)                                                                                \
  do {                                                                                             \
    VkResult r = (expr);                                                                           \
    if (r != VK_SUCCESS) {                                                                         \
      printf("Vulkan failure %d at line %d\n", (int)r, __LINE__);                                  \
      return 1;                                                                                    \
    }                                                                                              \
  } while (0)
int main(int argc, char **argv) {
  VkInstance instance;
  VkInstanceCreateInfo ii = {.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
  CHECK(vkCreateInstance(&ii, NULL, &instance));
  VkPhysicalDevice physical;
  uint32_t n = 1;
  CHECK(vkEnumeratePhysicalDevices(instance, &n, &physical));
  if (!n)
    return 2;
  VkPhysicalDeviceProperties props;
  vkGetPhysicalDeviceProperties(physical, &props);
  printf("Vulkan compute on %s\n", props.deviceName);
  float priority = 1;
  VkDeviceQueueCreateInfo qi = {.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO,
                                .queueCount = 1,
                                .pQueuePriorities = &priority};
  VkDeviceCreateInfo di = {.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO,
                           .queueCreateInfoCount = 1,
                           .pQueueCreateInfos = &qi};
  VkDevice device;
  CHECK(vkCreateDevice(physical, &di, NULL, &device));
  VkQueue queue;
  vkGetDeviceQueue(device, 0, 0, &queue);
  enum { count = 256, bytes = count * 4 };
  uint32_t seed = argc > 1 ? strtoul(argv[1], NULL, 10) : 11;
  VkBuffer buffers[2];
  VkDeviceMemory memory[2];
  uint32_t *data[2];
  VkDescriptorSetLayoutBinding bindings[2];
  VkDescriptorBufferInfo desc[2];
  VkWriteDescriptorSet writes[2];
  for (int i = 0; i < 2; i++) {
    VkBufferCreateInfo bi = {.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO,
                             .size = bytes,
                             .usage = VK_BUFFER_USAGE_STORAGE_BUFFER_BIT};
    CHECK(vkCreateBuffer(device, &bi, NULL, &buffers[i]));
    VkMemoryRequirements req;
    vkGetBufferMemoryRequirements(device, buffers[i], &req);
    VkMemoryAllocateInfo ai = {.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO,
                               .allocationSize = req.size};
    CHECK(vkAllocateMemory(device, &ai, NULL, &memory[i]));
    CHECK(vkBindBufferMemory(device, buffers[i], memory[i], 0));
    CHECK(vkMapMemory(device, memory[i], 0, bytes, 0, (void **)&data[i]));
    bindings[i] =
        (VkDescriptorSetLayoutBinding){.binding = i,
                                       .descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER,
                                       .descriptorCount = 1,
                                       .stageFlags = VK_SHADER_STAGE_COMPUTE_BIT};
    desc[i] = (VkDescriptorBufferInfo){buffers[i], 0, bytes};
  }
  for (unsigned i = 0; i < count; i++) {
    data[0][i] = i * i + seed;
    data[1][i] = 0;
  }
  VkDescriptorSetLayoutCreateInfo sli = {.sType =
                                             VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO,
                                         .bindingCount = 2,
                                         .pBindings = bindings};
  VkDescriptorSetLayout setLayout;
  CHECK(vkCreateDescriptorSetLayout(device, &sli, NULL, &setLayout));
  VkDescriptorPoolSize size = {VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 2};
  VkDescriptorPoolCreateInfo dpi = {.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO,
                                    .maxSets = 1,
                                    .poolSizeCount = 1,
                                    .pPoolSizes = &size};
  VkDescriptorPool pool;
  CHECK(vkCreateDescriptorPool(device, &dpi, NULL, &pool));
  VkDescriptorSetAllocateInfo dai = {.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO,
                                     .descriptorPool = pool,
                                     .descriptorSetCount = 1,
                                     .pSetLayouts = &setLayout};
  VkDescriptorSet set;
  CHECK(vkAllocateDescriptorSets(device, &dai, &set));
  for (int i = 0; i < 2; i++)
    writes[i] = (VkWriteDescriptorSet){.sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET,
                                       .dstSet = set,
                                       .dstBinding = i,
                                       .descriptorCount = 1,
                                       .descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER,
                                       .pBufferInfo = &desc[i]};
  vkUpdateDescriptorSets(device, 2, writes, 0, NULL);
  VkPipelineLayout layout;
  VkPipelineLayoutCreateInfo pli = {.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO,
                                    .setLayoutCount = 1,
                                    .pSetLayouts = &setLayout};
  CHECK(vkCreatePipelineLayout(device, &pli, NULL, &layout));
  VkShaderModule module;
  VkShaderModuleCreateInfo si = {.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO,
                                 .codeSize = sizeof vector_code,
                                 .pCode = vector_code};
  CHECK(vkCreateShaderModule(device, &si, NULL, &module));
  VkComputePipelineCreateInfo pi = {
      .sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO,
      .layout = layout,
      .stage = {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO,
                .stage = VK_SHADER_STAGE_COMPUTE_BIT,
                .module = module,
                .pName = "main"}};
  VkPipeline pipeline;
  CHECK(vkCreateComputePipelines(device, VK_NULL_HANDLE, 1, &pi, NULL, &pipeline));
  vkDestroyShaderModule(device, module, NULL);
  VkCommandPool commands;
  VkCommandPoolCreateInfo ci = {.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
  CHECK(vkCreateCommandPool(device, &ci, NULL, &commands));
  VkCommandBufferAllocateInfo alloc = {.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO,
                                       .commandPool = commands,
                                       .commandBufferCount = 1};
  VkCommandBuffer cmd;
  CHECK(vkAllocateCommandBuffers(device, &alloc, &cmd));
  VkCommandBufferBeginInfo begin = {.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
  CHECK(vkBeginCommandBuffer(cmd, &begin));
  vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipeline);
  vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, layout, 0, 1, &set, 0, NULL);
  vkCmdDispatch(cmd, count / 32, 1, 1);
  CHECK(vkEndCommandBuffer(cmd));
  VkSubmitInfo submit = {
      .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = 1, .pCommandBuffers = &cmd};
  CHECK(vkQueueSubmit(queue, 1, &submit, VK_NULL_HANDLE));
  CHECK(vkQueueWaitIdle(queue));
  for (unsigned i = 0; i < count; i++)
    if (data[1][i] != 7 * (i * i + seed) + i)
      return 3;
  printf("SPIR-V verified 256 values, first %u last %u\n", data[1][0], data[1][count - 1]);
  vkDestroyCommandPool(device, commands, NULL);
  vkDestroyPipeline(device, pipeline, NULL);
  vkDestroyPipelineLayout(device, layout, NULL);
  vkDestroyDescriptorPool(device, pool, NULL);
  vkDestroyDescriptorSetLayout(device, setLayout, NULL);
  for (int i = 0; i < 2; i++) {
    vkUnmapMemory(device, memory[i]);
    vkDestroyBuffer(device, buffers[i], NULL);
    vkFreeMemory(device, memory[i], NULL);
  }
  vkDestroyDevice(device, NULL);
  vkDestroyInstance(instance, NULL);
  return 0;
}
