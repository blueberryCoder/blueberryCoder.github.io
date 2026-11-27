---
title: Android动态链接技术一（ELF文件）
date: 2025-09-06 10:43:41
tags:
- [code]
categories:
- [code]
lang: zh-CN
---


# 前言
在 Android 开发中，无论是编写 Native（C/C++）代码、接入外部动态库、排查线上崩溃，还是实现 Native Hook、进行加固与逆向，都离不开对动态链接技术的理解。

# 动态库与位置无关代码

## 共享库
用高级语言（C/C++）写出来的程序，最终编译产物是二进制文件。我们引用第三方库时，用的通常是它的动态共享库；而我们自己开发的二方库，本身也可能依赖别的共享库，同时也可能被别的模块使用。

为了代码复用，当多个 Module 需要复用同一份代码时，可以把它剥离出来做成一个共享库。
<img src="/images/android/native_shared_library.png" alt="shared_library" width="720">
共享库又分为静态库和动态共享库。

## 静态共享库
静态库是编译时依赖，即编译程序时，会将共享库的内容打包到可执行程序中（假设我们是一个可执行程序，依赖一个共享库）。而静态库不会作为单独的文件和可执行程序发布。
<img src="/images/android/native_static_shared_library.png" alt="static_shared" width="720">

## 动态共享库
动态库是运行时依赖，即编译程序时，不会将共享库的内容打包到可执行程序。发布程序时需要将动态库一起发布。
<img src="/images/android/native_dynamic_shared_library.png" alt="dynamic_shared" width="720">

## 位置无关代码
因为动态库是在运行时才被加载的，加载位置（运行时地址）并不固定，所以要求代码必须是位置无关的（PIC，Position Independent Code）。
为了接下来的演示，我在 Android arm64 平台上写了如下代码：
```c++
#include <jni.h>
#include <string>

extern "C" {
    void SayHello() {
        printf("Hello World!");
    }

    void SayHelloWrapper() {
        static int i = 0 ;
        while(1)  {
            if (i++ % 2  == 0) {
                break;
            }
        }
        SayHello();
    }
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_blueberry_anative_MainActivity_stringFromJNI(
        JNIEnv* env,
        jobject /* this */) {
    std::string hello = "Hello from C++";

    SayHelloWrapper();
    return env->NewStringUTF(hello.c_str());
}

```
这段代码编译完成后，可以在 arm64-v8a 目录下得到动态库 libanative.so。

我们使用`objdump -d libanative.so` 对产物进行反汇编。可以得到：
```asm
...
   1dc68:	d65f03c0 	ret

000000000001dc6c <SayHelloWrapper>:
// 指令地址    机器码           汇编指令                 符号名（可选）
   1dc6c:	a9bf7bfd 	stp	x29, x30, [sp, #-16]!
   1dc70:	910003fd 	mov	x29, sp
   1dc74:	14000001 	b	1dc78 <SayHelloWrapper+0xc>
   1dc78:	f000014a 	adrp	x10, 48000 <_DYNAMIC+0x12b8>
   1dc7c:	b9446148 	ldr	w8, [x10, #1120]
   1dc80:	11000509 	add	w9, w8, #0x1
   1dc84:	b9046149 	str	w9, [x10, #1120]
   1dc88:	5280004a 	mov	w10, #0x2                   	// #2
   1dc8c:	1aca0d09 	sdiv	w9, w8, w10
   1dc90:	1b0a7d29 	mul	w9, w9, w10
   1dc94:	6b090108 	subs	w8, w8, w9
   1dc98:	35000068 	cbnz	w8, 1dca4 <SayHelloWrapper+0x38>
   1dc9c:	14000001 	b	1dca0 <SayHelloWrapper+0x34>
   1dca0:	14000002 	b	1dca8 <SayHelloWrapper+0x3c>
   1dca4:	17fffff5 	b	1dc78 <SayHelloWrapper+0xc>
   1dca8:	9400920e 	bl	424e0 <SayHello@plt>
   1dcac:	a8c17bfd 	ldp	x29, x30, [sp], #16
   1dcb0:	d65f03c0 	ret

000000000001dcb4 <Java_com_blueberry_anative_MainActivity_stringFromJNI>:
   1dcb4:	d10183ff 	sub	sp, sp, #0x60
...
```
上面的是SayHelloWrapper这个函数对应的汇编指令，我们来看这一行：
```asm
1dca0:	14000002 	b	1dca8 <SayHelloWrapper+0x3c>
```
这条指令对应的汇编语言是跳转到1dca8地址，即当前指令地址偏移2条指令（偏移量+2，单位是指令长度，换算成字节就是+8）。虽然反汇编的结果是直接指向这个地址值，但它的指令其实用的是相对偏移。这一点从它的机器码的低位其实可以看出端倪（它的末尾是2）。另外，这些指令的地址都是相对地址，并不是动态库被加载后的运行时地址。运行时的真实地址 = 基地址（load_bias）+ 这里的相对地址，load_bias 是动态库加载后执行段的起始地址。

这里的指令集是AArch64指令集，其中 B 指令的格式为：
```
31  30........5    0
|  opcode=000101   | imm26 |
- 高 6 位固定 = 000101 (0x05)
- 剩下 26 位是带符号偏移量 imm26（相对于当前指令地址，单位是 4 字节）
```
0x14000002的二进制是：`0001 0100 0000 0000 0000 0000 0000 0010`
这条指令的 opcode = 000101，imm26 = 2，所以偏移量 = 2 × 4 = 8 字节，也就是说目标地址在当前指令地址的基础上 +8 字节。当前指令地址是 0x1dca0，所以目标地址是 0x1dca8。那么无论这个动态库被加载到哪个位置，都不影响这条跳转指令的正确性。

## 绝对地址跳转

当跨模块调用时，比如我们上面的代码在SayHello中使用了libc的printf函数。编译器在编译期间无法知道这个函数的地址，那它又是怎么保证跳转正确的呢？
那么我们先来使用objdump看下SayHello函数的汇编指令：
```asm

000000000001dc50 <SayHello>:
   1dc50:	a9bf7bfd 	stp	x29, x30, [sp, #-16]!
   1dc54:	910003fd 	mov	x29, sp
   1dc58:	d0ffffa0 	adrp	x0, 13000 <GCC_except_table133+0x14>
   1dc5c:	913be000 	add	x0, x0, #0xef8
   1dc60:	94009224 	bl	424f0 <printf@plt>
   1dc64:	a8c17bfd 	ldp	x29, x30, [sp], #16
   1dc68:	d65f03c0 	ret
```
其中：
```asm
   1dc60:	94009224 	bl	424f0 <printf@plt>  
```
这条指令想跳转到 printf 函数，跳转地址是 424f0，对应的符号是 printf@plt。
我们使用`objdump -d -j .plt libanative.so`查看对应plt表，得到：
```asm
...
00000000000424f0 <printf@plt>:
   424f0:	b0000030 	adrp	x16, 47000 <_ZTVSt9bad_alloc@@Base+0x740>
   424f4:	f9402e11 	ldr	x17, [x16, #88]
   424f8:	91016210 	add	x16, x16, #0x58
   424fc:	d61f0220 	br	x17
...
```
可以看到地址 00000000000424f0 对应的代码段只有 4 条指令。这段代码通常被称为“蹦床”（trampoline），也叫跳板函数（stub）。下面我们逐行解释。

```asm
...
00000000000424f0 <printf@plt>:
   // x16 = GOT 基址页 0x47000（即 .got.plt 的起始页）。adrp 以当前页为基准取 4KB 页地址，仍与加载基址无关。
   424f0:	b0000030 	adrp	x16, 47000 <_ZTVSt9bad_alloc@@Base+0x740>
   // x17 = *(x16 + 88)：取的是"槽里存的值"，不是槽的地址。88 = 0x58，是 printf 的 GOT 槽在 .got.plt 中的偏移（0x47000 + 0x58 = 0x47058）。
   424f4:	f9402e11 	ldr	x17, [x16, #88]
   // x16 = x16 + 0x58 = 0x47058，也就是 printf 那个 GOT 槽的地址：把"槽的地址"留在 x16，
   // 而槽里存的值（真正的函数地址）在 x17，两者用途不同，别混为一谈。
   // 这个地址是 glibc 懒绑定解析器的"定位依据"：首次调用时槽里放的是 PLT0 的地址，解析器靠 x16
   // 反推出这是第几个重定位项，查符号表拿到 printf 的真实地址回填进该槽，然后再跳过去。
   // （Android 的 bionic 不做懒绑定，加载期就把槽填好了，x16 这步没有实际作用，见文末"Android 上的差异"。）
   424f8:	91016210 	add	x16, x16, #0x58
   // br x17：跳到 x17 里存的地址——首次调用进解析桩（顺手完成回填），之后再次调用就直接进 printf。
   424fc:	d61f0220 	br	x17
...
```
> 说明：这几条注释讲的是 glibc 的懒绑定（lazy binding）流程：槽 → PLT0 → `_dl_runtime_resolve` → 回填。Android 的 bionic 不走这套，`dlopen` 时就把所有槽绑定完（等价强制 `RTLD_NOW`），所以 `add x16` 那步拿到的槽地址没人使用，详见后文“Android 上的差异”。

上面的代码先找到 GOT 表的基地址，再加上当前函数对应槽的偏移；随后把槽里的值取到 x17 作为跳转地址，同时用 x16 保存槽的地址。也就是说，x16 存的是槽的地址，x17 存的是槽里的值，而槽里存的值就是目标函数的地址（假设已经完成延时绑定）。

> Tips：`x16`/`x17` 不是随手挑的。AAPCS64 把 `r16/IP0`、`r17/IP1` 规定为“can be used by call veneers and PLT code”的临时寄存器，链接器生成的桩可以随意覆盖、不必保存——所以这里的 `add x16, ...` 才敢直接把页基址毁掉。分工也就固定下来了：
>
> - x17 = 跳转目标：`br x17` 的落点。在这个桩里是槽里存的值（初始为 PLT0 的地址，解析完成后是 printf 的真实地址）。
> - x16 = 给解析器的地址参数：在这个桩里是 `&GOT[n]`（`0x47058`），既指明“要回填哪个槽”，也是解析器反算重定位下标的依据。
>
> 一句话：x16 回答“我是谁”，x17 回答“跳到哪”。后面 PLT0 那段是同一套路，只是 x16 换成了 `&GOT[2]`（解析器约定的 `ip0`），而真正的 `&GOT[n]` 早在函数桩的 `stp x16, x30` 时就压栈保存了。对比一下 x86-64：那边靠 `push $index` 把重定位下标显式地传给解析器，aarch64 没有这种便宜可占，只能拿槽地址当身份。

把上面这几段串起来，整条调用链是这样的（`SayHello` → `printf@plt` → `.got.plt` → `libc.so`）：

{% excalidraw plt_call %}

下面我们来看 GOT 表的信息，重点是 0x58 偏移对应的那个槽（0x47000 是 .got.plt 所在页的基址）。
因为.got.plt是数据段，我们用`objdump -s -j .got -j .got.plt libanative.so`来查看：

.got用来保存全局变量引用的地址，.got.plt用来保存函数引用的地址。

```asm
➜  arm64-v8a objdump -s -j .got  -j .got.plt libanative.so

libanative.so:     file format elf64-littleaarch64

Contents of section .got:
 46f18 00000000 00000000 00000000 00000000  ................
 46f28 00000000 00000000 00000000 00000000  ................
 46f38 00000000 00000000 00000000 00000000  ................
 46f48 00000000 00000000 00000000 00000000  ................
 46f58 00000000 00000000 00000000 00000000  ................
 46f68 00000000 00000000 00000000 00000000  ................
 46f78 00000000 00000000 00000000 00000000  ................
 46f88 00000000 00000000 00000000 00000000  ................
 46f98 00000000 00000000 00000000 00000000  ................
 46fa8 00000000 00000000 00000000 00000000  ................
 46fb8 00000000 00000000 00000000 00000000  ................
 46fc8 00000000 00000000 00000000 00000000  ................
 46fd8 00000000 00000000 00000000 00000000  ................
 46fe8 00000000 00000000 00000000 00000000  ................
 46ff8 00000000 00000000 00000000 00000000  ................
 47008 00000000 00000000 00000000 00000000  ................
 47018 00000000 00000000                    ........
Contents of section .got.plt:
 47020 00000000 00000000 00000000 00000000  ................
 47030 00000000 00000000 90240400 00000000  .........$......
 47040 90240400 00000000 90240400 00000000  .$.......$......
 47050 90240400 00000000 90240400 00000000  .$.......$......
 47060 90240400 00000000 90240400 00000000  .$.......$......
 47070 90240400 00000000 90240400 00000000  .$.......$......
 47080 90240400 00000000 90240400 00000000  .$.......$......
 47090 90240400 00000000 90240400 00000000  .$.......$......
 470a0 90240400 00000000 90240400 00000000  .$.......$......
```
最左边一列是数据的地址，后面 4 列是数据，以小端方式排列。一行显示 16 字节；那么 0x47000 + 0x58 对应的槽，就在 .got.plt 的第 4 行第 2 列。
它的值为 90240400 00000000；另外可以看到 0x47038 之前的槽都是 0，之后的每个槽都是 90240400 00000000（每个槽 8 字节）。

这里是因为，GOT表的前3个槽（`0x47020`、`0x47028`、`0x47030`）是ABI预留给动态链接器、不给我们的代码使用的；从`0x47038`开始的槽才对应具体函数，这些槽在链接期被写成PLT0的地址（`0x42490`），等着第一次调用时被解析器覆盖成真实地址。下面的`readelf -r`也能印证：`.rela.plt`里第一条重定位的偏移就是`0x47038`，前3个槽没有任何重定位项。

那为什么`objdump`看到这3个槽是0？因为`objdump -s`看的是磁盘上的文件镜像，而GOT是运行时表：这3个槽的值要由动态链接器在加载时写入，文件里只能是0占位。同理，`.got`整段是0也很正常——那里的槽服务于数据引用，靠`R_AARCH64_RELATIVE`/`R_AARCH64_GLOB_DAT`在加载时填，`readelf -r libanative.so`能看到这批重定位项。

具体来讲，在 Linux 系统（glibc）中，动态库被加载后 `ld.so` 会给这三个槽赋值：

GOT[0]：按 ABI 约定是 `.dynamic` 段的地址。aarch64 的懒绑定流程其实并不读它，所以它常被留成 0。

GOT[1]：`link_map` 指针，动态链接器内部维护的“这个 SO 是哪一份映射”的节点。解析器拿着它去做符号查找和重定位，同时也是 `_dl_runtime_resolve` 的第一个参数。

GOT[2]：`_dl_runtime_resolve` 的入口地址。上面 PLT0 里那句 `ldr x17, [x16, #48]; br x17` 取的就是它——GOT[2] 不填好，PLT0 就没法把控制权交给解析器。

这三条不是推测，glibc 在 `sysdeps/aarch64/dl-machine.h` 的 `elf_machine_runtime_setup` 里写得很直白：

```c
/* Set up the loaded object described by L so its unrelocated PLT
   entries will jump to the on-demand fixup code in dl-runtime.c.  */
elf_machine_runtime_setup (struct link_map *l, struct r_scope_elem *scope[],
                           int lazy, int profile)
{
  if (l->l_info[DT_JMPREL] && lazy)
    {
      got = (ElfW(Addr) *) D_PTR (l, l_info[DT_PLTGOT]);  /* .got.plt 基址 */
      got[1] = (ElfW(Addr)) l;                            /* link_map */
      got[2] = (ElfW(Addr)) &_dl_runtime_resolve;         /* 解析器入口 */
    }
}
```

<https://sourceware.org/git/?p=glibc.git;a=blob;f=sysdeps/aarch64/dl-machine.h>

注意两点：第一，`got[1]` 是 link_map、`got[2]` 才是解析器，两者别弄反（不少中文资料抄反了）；第二，整段赋值被 `if (l->l_info[DT_JMPREL] && lazy)` 包着——只有开懒绑定时才写。这正好解释了为什么在 Android 的 so 里这 3 个槽永远是 0。

> Tips：`link_map` 是加载器为每个已加载对象维护的“登记表”，GOT[1] 存的就是指向它的指针。下面这 5 个字段是 SVR4 约定的、与调试器（`r_debug`）通信的协议部分；bionic 的公开头文件 `link.h` 里也只有这几个字段：
>
> ```c
> struct link_map {
>     ElfW(Addr) l_addr;        /* ELF 文件地址与内存地址的差值，即 load_bias */
>     char *l_name;             /* 对象的绝对路径 */
>     ElfW(Dyn) *l_ld;          /* .dynamic 段在内存中的地址 */
>     struct link_map *l_next;  /* 已加载对象的双向链表 */
>     struct link_map *l_prev;
> };
> ```
>
> 但解析器真正要用的是 glibc 在这些字段后面追加的私有字段：`l_info[]`（按 `DT_*` 标签索引的动态段项，`DT_SYMTAB`、`DT_STRTAB`、`DT_JMPREL` 都从这里取）、`l_scope`（符号查找作用域）、`l_phdr`、`l_versions` 等。也就是说 `_dl_fixup(l, reloc_arg)` 里的 `l` 携带着“符号表在哪、字符串表在哪、作用域是谁”的全部信息，解析器只用 `reloc_arg` 加上 `l_info[]` 就能定位到本次要填的那条重定位。
>
> 另外，只有前 5 个字段是稳定的协议部分，后面的字段属于 glibc 内部实现、随版本变化，写代码时不要依赖它们的布局。

回到我们这个 Android 平台的 so：`0x47030` 正是 GOT[2]，它的值是 `0`，而不是 `_dl_runtime_resolve`。原因见本节末尾“Android 上的差异”。
另外我们也可以通过readelf查看槽位的属性：

```
$ readelf -r libanative.so

Relocation section '.rela.plt' at offset 0x11d88 contains 122 entries:
  Offset          Info           Type           Sym. Value    Sym. Name + Addend
000000047038  000100000402 R_AARCH64_JUMP_SL 0000000000000000 __cxa_finalize@LIBC + 0
000000047040  000200000402 R_AARCH64_JUMP_SL 0000000000000000 __cxa_atexit@LIBC + 0
000000047048  000300000402 R_AARCH64_JUMP_SL 0000000000000000 __register_atfork@LIBC + 0
000000047050  021400000402 R_AARCH64_JUMP_SL 000000000001dc50 SayHello + 0
000000047058  000400000402 R_AARCH64_JUMP_SL 0000000000000000 printf@LIBC + 0
000000047060  018900000402 R_AARCH64_JUMP_SL 000000000001dc6c SayHelloWrapper + 0
000000047068  01aa00000402 R_AARCH64_JUMP_SL 000000000001dd64 _ZNSt6__ndk112bas[...
```
printf 对应的槽，重定位类型是 `R_AARCH64_JUMP_SLOT`，表示这个 GOT 条目需要在运行时被填成目标函数的真实地址。

90240400 00000000 因为是小端存储的，所以对应的值是：0x42490，它就是PLT0的地址——链接器在链接期把每个函数槽都填成了这个值，含义是“每个外部函数的第一次调用都先落到 PLT0”。

另外注意 printf 那条重定位的偏移是 `0x47058`，正好等于 `adrp x16, 47000` 之后 `ldr x17, [x16, #88]` 访问的槽（0x47000 + 0x58），两处可以互相印证。
我们使用`objdump -d -j .plt libanative.so`来看.plt表来验证。
```asm
// PLT 表头（PLT0）
0000000000042490 <__cxa_finalize@plt-0x20>:
// 入栈保存 x16/IP0 与 LR（x30）：此刻 x16 还是 &GOT[n]，解析器要靠它知道是哪个槽（PLT0 随后会覆盖 x16，所以必须先存）
   42490:	a9bf7bf0 	stp	x16, x30, [sp, #-16]!
// x16 = 0x47000：.got.plt 所在页的基址（adrp 只能按 4KB 页取址，注意它不是 .got.plt 的起点 0x47020）
   42494:	b0000030 	adrp	x16, 47000 <_ZTVSt9bad_alloc@@Base+0x740>
// x17 = *(0x47000 + 48) = *(0x47030)：0x47030 是 .got.plt 起点的第 3 个槽 GOT[2]，里面存的就是解析器入口
// 注意：文件里这个槽是 0，要等 ld.so 在加载时把它写成 _dl_runtime_resolve（见下方 glibc 源码）
   42498:	f9401a11 	ldr	x17, [x16, #48]
// x16 = .got.plt + 0x30 = 0x47030，即 &GOT[2]（glibc 约定解析器的第一个参数 ip0 = &PLTGOT[2]）
// 注意：真正的“当前槽地址”（&GOT[n]）不在这里传，而是上一行 stp 时由调用它的那个桩压栈保存
   4249c:	9100c210 	add	x16, x16, #0x30
//  跳到解析器（_dl_runtime_resolve 的桩）   
   424a0:	d61f0220 	br	x17
   424a4:	d503201f 	nop
   424a8:	d503201f 	nop
   424ac:	d503201f 	nop
...
```
从上面的分析（以 glibc 为例），我们在第一次调用 printf 这个外部函数时，由于 GOT 表中的条目是指向 PLT0，所以我们最终调用了 `_dl_runtime_resolve` 函数。 

_dl_runtime_resolve 怎么知道要解析谁？它从 x16 拿到槽的地址，结合 .rela.plt 就能知道这是第几条重定位、对应哪个符号，再顺着符号表找到目标函数的真实地址；然后跳过去，并把地址写回这个槽。这样下次再调用同一个函数，直接从槽里取地址即可，不必再解析 —— 这个机制就叫延时绑定（lazy binding）。

_dl_runtime_resolve 是 glibc 里的一段汇编实现，位于 dl-trampoline.S，大致实现如下：
```asm

/* RELA relocatons are 3 pointers */
#define RELA_SIZE (PTR_SIZE * 3)

	.text
	.globl _dl_runtime_resolve
	.type _dl_runtime_resolve, #function
	cfi_startproc
	.align 2
_dl_runtime_resolve:
	/* AArch64 we get called with:
	   ip0		&PLTGOT[2]
	   ip1		temp(dl resolver entry point)
	   [sp, #8]	lr
	   [sp, #0]	&PLTGOT[n]
	 */

	cfi_rel_offset (lr, 8)

	/* Save arguments.  */
	stp	x8, x9, [sp, #-(80+8*16)]!
	cfi_adjust_cfa_offset (80+8*16)
	cfi_rel_offset (x8, 0)
	cfi_rel_offset (x9, 8)
```
<https://elixir.bootlin.com/glibc/glibc-2.29/source/sysdeps/aarch64/dl-trampoline.S>

### Android 上的差异：没有懒绑定

上面这套“槽里放 PLT0 → PLT0 调 `_dl_runtime_resolve` → 解析器回填槽 → 下次直达”的流程，是 glibc 的行为。Android 用的 bionic libc 里没有 `_dl_runtime_resolve` 这个函数，也不做懒绑定，bionic 自己的头文件写得很直接：

> Not supported on Android. Android always uses RTLD_NOW for security reasons.
> Resolving all undefined symbols before dlopen() returns means that RELRO
> protections can be applied to the PLT before dlopen() returns.
>
> —— `bionic/libc/include/dlfcn.h` 中 `RTLD_LAZY` 的注释

<https://android.googlesource.com/platform/bionic/+/refs/heads/main/libc/include/dlfcn.h>

落到链接器代码上，`relocate()` 对 `DT_JMPREL` 是一次性全部处理，没有“留到首次调用”的分支（日志里打印的是 `[ relocating %s plt rela ]`）：

<https://android.googlesource.com/platform/bionic/+/refs/heads/main/linker/linker_relocate.cpp>

这正好解释了本文 dump 里的几个现象：

1. GOT[0]~GOT[2] 在 Android 上恒为 0。glibc 那边由 `ld.so` 写进去的 link_map 和解析器地址，bionic 从来不写；`elf_machine_runtime_setup` 那段代码在 bionic 里根本不存在。
2. 函数槽在 so 加载（`dlopen` 返回前）时就被 `R_AARCH64_JUMP_SLOT` 写成真实地址——printf 的槽里是 libc 中 printf 的实际地址，文件里看到的 `0x42490` 只是链接器留下的初值，加载时先被重定位改成运行时地址、再被 JUMP_SLOT 覆盖。
3. PLT0（`0x42490`）这段代码在 Android 上永远不会被执行：它的 `ldr x17, [x16, #48]` 读的正是 GOT[2]，而 GOT[2] 是 0，真跳过去就是跳到 0 地址；bionic 提前把每个槽填好，每个桩的 `br x17` 直接进真实函数，根本轮不到 PLT0。
4. 前面按懒绑定讲的 `add x16, x16, #slot`（把槽地址交给解析器）在 Android 上没有实际作用——没人读 x16。

想自己验证的话，三组命令足够：

```shell
# 1. 文件镜像里的槽值（0x47020~0x47037 是预留槽，0x47038 起是 PLT0 初值）
objdump -s -j .got -j .got.plt libanative.so

# 2. 谁负责填这些槽：从 0x47038 开始才是 JUMP_SLOT，前 3 个槽不在其中
readelf -r libanative.so | grep -E "JUMP_SLOT|RELATIVE"

# 3. 有没有开全量绑定（BIND_NOW）
readelf -d libanative.so | grep -E "BIND_NOW|FLAGS"
```

所以：“前几项是 0”不是 Android 特有的现象，Linux 上看文件镜像同样也是 0（都是运行时写）；真正的平台差异在运行时——glibc 会把 GOT[1]、GOT[2] 填好并维持懒绑定，bionic 则一个都不填，改成加载期全量绑定。

这个选择换来的是安全收益：加载期全绑定 + RELRO，PLT/GOT 在 so 加载返回前就可以设为只读，GOT 覆盖类攻击少了一个落点，这也是 bionic 把 `RTLD_LAZY` 直接当 `RTLD_NOW` 的原因。

# ELF文件格式

ELF（Executable and Linkable Format）常见发音：(/ɛlf/)，elf的中文意义也有小精灵、精灵族的意思。ELF文件是linux平台使用的一个二进制文件格式。我们平时的.o文件(可重定位文件)、so文件、可执行文件、coredump文件都是ELF文件格式。

<img src="/images/android/native_elf_brief.png" alt="elf_brief" width="720">

## 编译链接流程
如图描述了c/c++程序编译&链接的流程。
<img src="/images/android/native_c_compilation.png" alt="elf_brief" width="720">

## Ehdr 
Ehdr 定义了文件的基础信息，位于整个文件的开头：文件标识（Magic 为 'E','L','F'）、ELF 版本号、CPU 架构类型、程序入口的虚拟地址、Program header 表的偏移和数量、Section Header 表的偏移和数量、Section String 表的偏移和大小等等。


```cpp
#define EI_NIDENT (16)
// 32 bit
typedef struct
{
  unsigned char	e_ident[EI_NIDENT];	/* Magic number and other info */
  Elf32_Half	e_type;			/* Object file type */
  Elf32_Half	e_machine;		/* Architecture */
  Elf32_Word	e_version;		/* Object file version */
  Elf32_Addr	e_entry;		/* Entry point virtual address */
  Elf32_Off	e_phoff;		/* Program header table file offset */
  Elf32_Off	e_shoff;		/* Section header table file offset */
  Elf32_Word	e_flags;		/* Processor-specific flags */
  Elf32_Half	e_ehsize;		/* ELF header size in bytes */
  Elf32_Half	e_phentsize;		/* Program header table entry size */
  Elf32_Half	e_phnum;		/* Program header table entry count */
  Elf32_Half	e_shentsize;		/* Section header table entry size */
  Elf32_Half	e_shnum;		/* Section header table entry count */
  Elf32_Half	e_shstrndx;		/* Section header string table index */
} Elf32_Ehdr;

// 64bit
typedef struct
{
  unsigned char	e_ident[EI_NIDENT];	/* Magic number and other info */
  Elf64_Half	e_type;			/* Object file type */
  Elf64_Half	e_machine;		/* Architecture */
  Elf64_Word	e_version;		/* Object file version */
  Elf64_Addr	e_entry;		/* Entry point virtual address */
  Elf64_Off	e_phoff;		/* Program header table file offset */
  Elf64_Off	e_shoff;		/* Section header table file offset */
  Elf64_Word	e_flags;		/* Processor-specific flags */
  Elf64_Half	e_ehsize;		/* ELF header size in bytes */
  Elf64_Half	e_phentsize;		/* Program header table entry size */
  Elf64_Half	e_phnum;		/* Program header table entry count */
  Elf64_Half	e_shentsize;		/* Section header table entry size */
  Elf64_Half	e_shnum;		/* Section header table entry count */
  Elf64_Half	e_shstrndx;		/* Section header string table index */
} Elf64_Ehdr;

```
e_ident的结构为：
<img src="/images/android/native_elf_ident.png" alt="ident" width="720">

通过`readelf -h libanative.so`我们也能查看文件的头信息。

```
➜  arm64-v8a readelf -h libanative.so
ELF Header:
  Magic:   7f 45 4c 46 02 01 01 00 00 00 00 00 00 00 00 00
  Class:                             ELF64
  Data:                              2's complement, little endian
  Version:                           1 (current)
  OS/ABI:                            UNIX - System V
  ABI Version:                       0
  Type:                              DYN (Shared object file)
  Machine:                           AArch64
  Version:                           0x1
  Entry point address:               0x0
  Start of program headers:          64 (bytes into file)
  Start of section headers:          1897688 (bytes into file)
  Flags:                             0x0
  Size of this header:               64 (bytes)
  Size of program headers:           56 (bytes)
  Number of program headers:         9
  Size of section headers:           64 (bytes)
  Number of section headers:         34
  Section header string table index: 32
```
文件头信息中，多数信息是固定不变的（Magic、Version、Machine 等）。所以重点关注 e_phoff、e_shoff、e_phnum、e_shnum、e_shstrndx 这几个值。这几个字段描述了三类信息：Section头、Program头、字符串。

Section 和 Program 是对同一个文件的两种描述视角：Section 面向不加载时的静态分析，Program header 描述的是文件加载后的运行时视角。

## Shdr
Section Header, ELF文件中的代码(code)、数据(data)分为了一些连续的块。Section Header就是描述这些块的名称、类型、在文件中的偏移、被加载后的虚拟地址（应该被加载在什么地方）、大小等。为了节省篇幅，我后续只贴出64位的数据结构。

```cpp
typedef struct
{
  Elf64_Word	sh_name;		/* Section name (string tbl index) */
  Elf64_Word	sh_type;		/* Section type */
  Elf64_Xword	sh_flags;		/* Section flags */
  Elf64_Addr	sh_addr;		/* Section virtual addr at execution */
  Elf64_Off	sh_offset;		/* Section file offset */
  Elf64_Xword	sh_size;		/* Section size in bytes */
  Elf64_Word	sh_link;		/* Link to another section */
  Elf64_Word	sh_info;		/* Additional section information */
  Elf64_Xword	sh_addralign;		/* Section alignment */
  Elf64_Xword	sh_entsize;		/* Entry size if section holds table */
} Elf64_Shdr;
```
这里的sh_name描述了Section的名称，但它并不是一个字符串而是指向字符串表的索引。字符串表也是一个Section，它是一个字符串池，也有自己的压缩方式。
我们可以使用`readelf -S libanative.so`来查看ELF文件中的所有Section Header:
```
➜  arm64-v8a readelf -S libanative.so
There are 34 section headers, starting at offset 0x1cf4d8:

Section Headers:
  [Nr] Name              Type             Address           Offset
       Size              EntSize          Flags  Link  Info  Align
  [ 0]                   NULL             0000000000000000  00000000
       0000000000000000  0000000000000000           0     0     0
  [ 1] .note.androi[...] NOTE             0000000000000238  00000238
       0000000000000098  0000000000000000   A       0     0     4
  [ 2] .note.gnu.bu[...] NOTE             00000000000002d0  000002d0
       0000000000000024  0000000000000000   A       0     0     4
  [ 3] .dynsym           DYNSYM           00000000000002f8  000002f8
       0000000000003708  0000000000000018   A       7     1     8
  [ 4] .gnu.version      VERSYM           0000000000003a00  00003a00
       0000000000000496  0000000000000002   A       3     0     2
  [ 5] .gnu.version_r    VERNEED          0000000000003e98  00003e98
       0000000000000040  0000000000000000   A       7     2     4
  [ 6] .gnu.hash         GNU_HASH         0000000000003ed8  00003ed8
       0000000000000e2c  0000000000000000   A       3     0     8
  [ 7] .dynstr           STRTAB           0000000000004d04  00004d04
       000000000000484a  0000000000000000   A       0     0     1
  [ 8] .rela.dyn         RELA             0000000000009550  00009550
       0000000000008838  0000000000000018   A       3     0     8
  [ 9] .rela.plt         RELA             0000000000011d88  00011d88
       0000000000000b70  0000000000000018  AI       3    21     8
  [10] .gcc_except_table PROGBITS         00000000000128f8  000128f8
       0000000000000bc0  0000000000000000   A       0     0     4
  [11] .rodata           PROGBITS         00000000000134c0  000134c0
       000000000000364c  0000000000000000 AMS       0     0     16
  [12] .eh_frame_hdr     PROGBITS         0000000000016b0c  00016b0c
       0000000000001534  0000000000000000   A       0     0     4
  [13] .eh_frame         PROGBITS         0000000000018040  00018040
       0000000000005ba4  0000000000000000   A       0     0     8
  [14] .text             PROGBITS         000000000001dbf0  0001dbf0
       0000000000024894  0000000000000000  AX       0     0     16
  [15] .plt              PROGBITS         0000000000042490  00042490
       00000000000007c0  0000000000000000  AX       0     0     16
  [16] .data.rel.ro      PROGBITS         0000000000043c50  00042c50
       00000000000030e0  0000000000000000  WA       0     0     8
  [17] .fini_array       FINI_ARRAY       0000000000046d30  00045d30
       0000000000000010  0000000000000000  WA       0     0     8
  [18] .init_array       INIT_ARRAY       0000000000046d40  00045d40
       0000000000000008  0000000000000000  WA       0     0     8
  [19] .dynamic          DYNAMIC          0000000000046d48  00045d48
       00000000000001d0  0000000000000010  WA       7     0     8
  [20] .got              PROGBITS         0000000000046f18  00045f18
       0000000000000108  0000000000000000  WA       0     0     8
  [21] .got.plt          PROGBITS         0000000000047020  00046020
       00000000000003e8  0000000000000000  WA       0     0     8
  [22] .data             PROGBITS         0000000000048408  00046408
       0000000000000058  0000000000000000  WA       0     0     8
  [23] .bss              NOBITS           0000000000048460  00046460
       0000000000000ac0  0000000000000000  WA       0     0     16
  [24] .comment          PROGBITS         0000000000000000  00046460
       00000000000000b1  0000000000000001  MS       0     0     1
  [25] .debug_abbrev     PROGBITS         0000000000000000  00046511
       0000000000004286  0000000000000000           0     0     1
  [26] .debug_info       PROGBITS         0000000000000000  0004a797
       000000000006df30  0000000000000000           0     0     1
  [27] .debug_ranges     PROGBITS         0000000000000000  000b86c7
       0000000000022bd0  0000000000000000           0     0     1
  [28] .debug_str        PROGBITS         0000000000000000  000db297
       000000000003acd0  0000000000000001  MS       0     0     1
  [29] .debug_line       PROGBITS         0000000000000000  00115f67
       0000000000025b35  0000000000000000           0     0     1
  [30] .debug_loc        PROGBITS         0000000000000000  0013ba9c
       000000000006f3b4  0000000000000000           0     0     1
  [31] .symtab           SYMTAB           0000000000000000  001aae50
       0000000000010ed8  0000000000000018          33   2303     8
  [32] .shstrtab         STRTAB           0000000000000000  001bbd28
       0000000000000163  0000000000000000           0     0     1
  [33] .strtab           STRTAB           0000000000000000  001bbe8b
       0000000000013649  0000000000000000           0     0     1
```

重点看下字段的类型：

**sh_type**

    - SHT_NULL ：Section入口（未使用）
    - SHT_PROGBITS ：存放指令、常量。
    - SHT_SYMTAB ： 静态符号表
    - SHT_STRTAB： 字符串表
    - SHT_RELA： 重定位信息(有addends)
    - SHT_HASH： 哈希表
    - SHT_DYNAMIC： 动态链接信息
    - SHT_NOTE： Note
    - SHT_NOBITS： 未初始化数据
    - SHT_REL: 重定位信息(无addends)
    - SHT_DYNSYM：动态链接符号表

**sh_flags**

    - SHF_WRITE：运行时可写入。
    - SHF_ALLOC：运行时将被加载到虚拟内存。
    - SHF_EXECINSTR： 包含可执行指令。

**sh_addr**

该Section在运行时的虚拟地址。

**sh_offset**

该Section在ELF文件中的偏移。        

## 常见的Section

- .init
存放程序最开始执行时的任务。（可执行文件中，这里面的程序会运行在main函数之前）。
- .fini
存放程序结束时需要运行的代码。
- .text
存放用户写的代码。
- .bss
存放没有初始化的数据，它不占用磁盘（避免空间开销）所以它的数据会在运行时被初始化为0。编译器/链接器只需要知道 .bss 这块区域需要多大。
- .data
存放程序的初始化数据。
- .rodata
存放程序的只读数据，如程序中用到的字符串。
- .plt
即 Procedure Linkage Table上文已经提到，它和GOT表一起来实现调用外部函数。
- .got.plt
用于延时绑定，上文已经提到。
- .rel.*
包含重定位信息，_dl_runtime_resolve 借助它来查找外部函数并修改 GOT 表。
- .rela.*
同上，只是它有addend信息。
- .dynamic
动态链接的数据结构和对象，用来描述依赖库、符号表、重定位信息、初始化/析构函数等；它是动态链接工作的“说明书”。
- .init_array
存放一组函数指针，这组函数会在可执行文件初始化后立即执行。C 语言中用 `__attribute__((constructor))` 标记的函数就会放在这里。
- .fini_array
与.init_array相反，程序销毁的时候执行。
- .shstrtab
字符串表，存放一些节区名（.text、.data 等）
- .symtab
符号表，如存放函数、变量的符号。
- .strtab
字符串表，符号名（函数、变量、文件名等）
- .dynsym
动态链接符号表。
- .dynstr
字符串表，用于动态链接时。
- .interp
动态链接器（program interpreter）的路径：Android 上是 `/system/bin/linker64`，x86-64 Linux 上是 `/lib64/ld-linux-x86-64.so.2`。
- .rel.dyn
全局变量可重定位表。
- .rel.plt
函数可重定位表。
- .eh_frame
发生crash后，用于栈展开（unwind）。

> 顺带说明：`RTLD_LAZY` / `RTLD_NOW` 是 `dlopen()` 的加载标志，不是 ELF 里的节。`RTLD_LAZY` 表示懒解析——符号第一次被调用时才解析；`RTLD_NOW` 表示在 `dlopen()` 返回前把未定义符号全部解析完（慢一点但更安全，配合 RELRO 可以让 PLT 提前只读）。Android 的 bionic 不支持 `RTLD_LAZY`，会直接按 `RTLD_NOW` 处理。

为了加载可执行文件，我们需要以不同的方式组织 code 和 data，所以 ELF 还有另一种逻辑视图（运行视图），叫做 segment，用于运行时。相对应的，上面讲的 Section 用在静态链接时，以及我们用工具分析二进制文件时。

所以理论上 Section 信息在运行时是可选的（我分析 bionic 时发现，如果存在 section 信息，加载器也会读取）。程序通过 Program header 就能知道如何把这个 ELF 文件加载到内存里。

## Phdr
与Shdr相对，Phdr是提供segments视图(运行视图)，它给操作系统或动态链接器（dynamic-linker）提供了如何去加载这个程序的信息。与之相对的Shdr可以看作是提供给程序静态链接用的。
```cpp
typedef struct
{
  Elf64_Word	p_type;		/* Segment type */
  Elf64_Word	p_flags;		/* Segment flags */
  Elf64_Off	p_offset;		/* Segment file offset */
  Elf64_Addr	p_vaddr;		/* Segment virtual address */
  Elf64_Addr	p_paddr;		/* Segment physical address */
  Elf64_Xword	p_filesz;		/* Segment size in file */
  Elf64_Xword	p_memsz;		/* Segment size in memory */
  Elf64_Xword	p_align;		/* Segment alignment */
} Elf64_Phdr;
```
这个头信息描述了 Segment 的类型、标志、在 ELF 文件中的偏移、被加载的虚拟地址、物理地址、该 Segment 在文件中的大小、在内存中的占用大小等。

**p_offset**

Segment在文件中的偏移。

**p_vaddr**

Segment在内存中的虚拟地址，（对于可加载段，p_vaddr % PAGE_SIZE 必须和 p_offset % PAGE_SIZE相等）。

**p_paddr**

物理地址，适用于没有MMU的操作系统，对于现代的操作系统无用。

**p_memsz**

Segment在内存中的大小。（一些Section只指定了需要在内存中分配多大空间，并不要求将Section中的数据映射到内存，比如.bss）。

同样我们可以用readelf查看Segments Header的信息。
```
➜  arm64-v8a readelf -l libanative.so

Elf file type is DYN (Shared object file)
Entry point 0x0
There are 9 program headers, starting at offset 64

Program Headers:
  Type           Offset             VirtAddr           PhysAddr
                 FileSiz            MemSiz              Flags  Align
  PHDR           0x0000000000000040 0x0000000000000040 0x0000000000000040
                 0x00000000000001f8 0x00000000000001f8  R      0x8
  LOAD           0x0000000000000000 0x0000000000000000 0x0000000000000000
                 0x0000000000042c50 0x0000000000042c50  R E    0x1000
  LOAD           0x0000000000042c50 0x0000000000043c50 0x0000000000043c50
                 0x00000000000037b8 0x00000000000037b8  RW     0x1000
  LOAD           0x0000000000046408 0x0000000000048408 0x0000000000048408
                 0x0000000000000058 0x0000000000000b18  RW     0x1000
  DYNAMIC        0x0000000000045d48 0x0000000000046d48 0x0000000000046d48
                 0x00000000000001d0 0x00000000000001d0  RW     0x8
  GNU_RELRO      0x0000000000042c50 0x0000000000043c50 0x0000000000043c50
                 0x00000000000037b8 0x00000000000043b0  R      0x1
  GNU_EH_FRAME   0x0000000000016b0c 0x0000000000016b0c 0x0000000000016b0c
                 0x0000000000001534 0x0000000000001534  R      0x4
  GNU_STACK      0x0000000000000000 0x0000000000000000 0x0000000000000000
                 0x0000000000000000 0x0000000000000000  RW     0x0
  NOTE           0x0000000000000238 0x0000000000000238 0x0000000000000238
                 0x00000000000000bc 0x00000000000000bc  R      0x4

 Section to Segment mapping:
  Segment Sections...
   00
   01     .note.android.ident .note.gnu.build-id .dynsym .gnu.version .gnu.version_r .gnu.hash .dynstr .rela.dyn .rela.plt .gcc_except_table .rodata .eh_frame_hdr .eh_frame .text .plt
   02     .data.rel.ro .fini_array .init_array .dynamic .got .got.plt
   03     .data .bss
   04     .dynamic
   05     .data.rel.ro .fini_array .init_array .dynamic .got .got.plt
   06     .eh_frame_hdr
   07
   08     .note.android.ident .note.gnu.build-id
```
从上面的信息中，可以看到各 Segment 被映射的地址范围、标记、权限信息，以及每个 Segment 与 Section 的对应关系。
这个so文件中：

PHDR：是Program Header自身。

GNU_STACK：表示程序栈是否允许可执行权限，其 p_flags 一般是 RW，表示栈不可执行。

LOAD：有 3 个 LOAD 段，执行权限分别是 R、RE、RW。

DYNAMIC： 内存映射结束后，dynamic linker还会去查找外部符号（函数、变量）的地址，并填写 GOT 表的 Slot，这个过程叫重定位，相关信息都在 .dynamic 中。

NOTE： 是一些非必要的注释信息，其中.note.gnu.build-id是动态库的build-id信息。

GNU_EH_FRAME：用于栈回溯。

# 符号与符号表

符号是一些data或code的一种符号化引用，例如一些函数、变量的引用。

它的结构如下：
```
typedef struct
{
  Elf64_Word	st_name;		/* Symbol name (string tbl index) */
  unsigned char	st_info;		/* Symbol type and binding */
  unsigned char st_other;		/* Symbol visibility */
  Elf64_Section	st_shndx;		/* Section index */
  Elf64_Addr	st_value;		/* Symbol value */
  Elf64_Xword	st_size;		/* Symbol size */
} Elf64_Sym;
```

**st_name**

符号名称。

**st_info**

符号的 binding 和类型，binding 有：

- STB_LOCAL：局部符号（仅当前文件可见）
- STB_GLOBAL：全局符号（可导出/可被其他文件引用）
- STB_WEAK：弱符号（可被同名全局符号覆盖）

常见的类型有：

- STT_NOTYPE： 未定义类型
- STT_FUNC： 函数类型、或其它可执行代码类型。
- STT_OBJECT：数据对象类型
- STT_SECTION： Section类型

**st_other**

符号的可见性：

- STV_DEFAULT： 由符号的binding来决定。
- STV_PROTECTED：符号对其他模块可见，但不能被重定义
- STV_HIDDEN：符号对其他模块不可见，但在本模块内可用
- STV_INTERNAL：内部可见性（保留，通常不用）

## 符号表

符号存放在符号表中，其中.dynsym存放GLOBAL和WEAK类的符号、.symtab存放GLOBAL、WEAK、LOCAL符号。因此.dynsym是.symtab的一个子集。每个符号表都有与之对应的字符串表：.dynsym 对应 .dynstr，.symtab 对应 .strtab。
使用命令`readelf --dyn-sym -W  libanative.so` 可以查看符号表中的符号信息：
```
➜  arm64-v8a readelf --dyn-sym -W  libanative.so

Symbol table '.dynsym' contains 587 entries:
   Num:    Value          Size Type    Bind   Vis      Ndx Name
     0: 0000000000000000     0 NOTYPE  LOCAL  DEFAULT  UND
     1: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND __cxa_finalize@LIBC (2)
     2: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND __cxa_atexit@LIBC (2)
     3: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND __register_atfork@LIBC (2)
     4: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND printf@LIBC (2)
     5: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND __stack_chk_fail@LIBC (2)
     6: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND strlen@LIBC (2)
     7: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND memmove@LIBC (2)
     8: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND memcpy@LIBC (2)
     9: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND memchr@LIBC (2)
    10: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND memset@LIBC (2)
    ...
   532: 000000000001dc50    28 FUNC    GLOBAL DEFAULT   14 SayHello
   ...    
```
也可以使用`readelf -s` 将.dynsym和.symtab中的符号都打印出来：
```
➜  arm64-v8a readelf -s -W  libanative.so

Symbol table '.dynsym' contains 587 entries:
   Num:    Value          Size Type    Bind   Vis      Ndx Name
     0: 0000000000000000     0 NOTYPE  LOCAL  DEFAULT  UND
     1: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND __cxa_finalize@LIBC (2)
     2: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND __cxa_atexit@LIBC (2)
     3: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND __register_atfork@LIBC (2)
     4: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND printf@LIBC (2)
     5: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND __stack_chk_fail@LIBC (2)
     6: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND strlen@LIBC (2)
...
   292: 00000000000248a0     0 NOTYPE  LOCAL  DEFAULT   14 $x.170
   293: 0000000000024a44     0 NOTYPE  LOCAL  DEFAULT   14 $x.171
   294: 0000000000024b84     0 NOTYPE  LOCAL  DEFAULT   14 $x.172
   295: 0000000000024cc4     0 NOTYPE  LOCAL  DEFAULT   14 $x.173
   296: 0000000000024e04     0 NOTYPE  LOCAL  DEFAULT   14 $x.174
   297: 0000000000012f74     0 NOTYPE  LOCAL  DEFAULT   10 GCC_except_table129
   298: 0000000000012f74     0 NOTYPE  LOCAL  DEFAULT   10 $d.175
   299: 0000000000024fb4     0 NOTYPE  LOCAL  DEFAULT   14 $x.176
   300: 0000000000012f8c     0 NOTYPE  LOCAL  DEFAULT   10 GCC_except_table130
   301: 0000000000012f8c     0 NOTYPE  LOCAL  DEFAULT   10 $d.177
   302: 0000000000025164     0 NOTYPE  LOCAL  DEFAULT   14 $x.178
   303: 0000000000012fa4     0 NOTYPE  LOCAL  DEFAULT   10 GCC_except_table131
   304: 0000000000012fa4     0 NOTYPE  LOCAL  DEFAULT   10 $d.179
   305: 00000000000148a0     0 NOTYPE  LOCAL  DEFAULT   11 $d.180
   306: 000000000002530c     0 NOTYPE  LOCAL  DEFAULT   14 $x.181
   307: 0000000000012fbc     0 NOTYPE  LOCAL  DEFAULT   10 GCC_except_table132
   308: 0000000000012fbc     0 NOTYPE  LOCAL  DEFAULT   10 $d.182
   309: 0000000000025510     0 NOTYPE  LOCAL  DEFAULT   14 $x.183
   310: 0000000000012fec     0 NOTYPE  LOCAL  DEFAULT   10 GCC_except_table133
   311: 0000000000012fec     0 NOTYPE  LOCAL  DEFAULT   10 $d.184
   312: 0000000000025710     0 NOTYPE  LOCAL  DEFAULT   14 $x.185
   313: 000000000001301c     0 NOTYPE  LOCAL  DEFAULT   10 GCC_except_table134
   314: 000000000001301c     0 NOTYPE  LOCAL  DEFAULT   10 $d.186
   315: 0000000000025908     0 NOTYPE  LOCAL  DEFAULT   14 $x.187
   316: 0000000000025940     0 NOTYPE  LOCAL  DEFAULT   14 $x.188     
```
可以看到.symtab中的符号的数量远比.dynsym 中的符号数量多得多，而多出来的符号只是用于调试，不会影响程序的正常运行。因此一般的release的动态库中，都会把 .symtab 给裁剪掉。所以局部符号是外部不可见的。

## Hash表
我们知道dlsym等接口可以通过符号名查找符号的地址，这是如何实现的呢？

最简单的，我们可以通过Section Headers等信息，获取 .dynsym 或者 .symtab 的地址，然后遍历一下符号表中的所有符号，并匹配符号名即可。显然这种方式效率太低。

为了提升加载速度和运行效率，ELF 采用 hash 查找：传入符号名，用 hash 算得符号在符号表中的下标（index）。

有两种hash表，分别为 .hash 和 .gnu_hash ，可以只存在一种，也可以同时存在两种。

```
➜  arm64-v8a readelf -S  libanative.so
There are 34 section headers, starting at offset 0x1cf4d8:

Section Headers:
  [Nr] Name              Type             Address           Offset
       Size              EntSize          Flags  Link  Info  Align
  [ 0]                   NULL             0000000000000000  00000000
       0000000000000000  0000000000000000           0     0     0
  [ 1] .note.androi[...] NOTE             0000000000000238  00000238
       0000000000000098  0000000000000000   A       0     0     4
  [ 2] .note.gnu.bu[...] NOTE             00000000000002d0  000002d0
       0000000000000024  0000000000000000   A       0     0     4
  [ 3] .dynsym           DYNSYM           00000000000002f8  000002f8
       0000000000003708  0000000000000018   A       7     1     8
  [ 4] .gnu.version      VERSYM           0000000000003a00  00003a00
       0000000000000496  0000000000000002   A       3     0     2
  [ 5] .gnu.version_r    VERNEED          0000000000003e98  00003e98
       0000000000000040  0000000000000000   A       7     2     4
// Hash表       
  [ 6] .gnu.hash         GNU_HASH         0000000000003ed8  00003ed8
       0000000000000e2c  0000000000000000   A       3     0     8
  [ 7] .dynstr           STRTAB           0000000000004d04  00004d04
       000000000000484a  0000000000000000   A       0     0     1
  [ 8] .rela.dyn         RELA             0000000000009550  00009550
       0000000000008838  0000000000000018   A       3     0     8
  [ 9] .rela.plt         RELA             0000000000011d88  00011d88
```
以 GNU hash 为例，大致算法实现如下：

- 来自bionic libc:

```cpp
// linker_soinfo.cpp

const ElfW(Sym)* soinfo::find_symbol_by_name(SymbolName& symbol_name,
                                             const version_info* vi) const {
  return is_gnu_hash() ? gnu_lookup(symbol_name, vi) : elf_lookup(symbol_name, vi);
}

const ElfW(Sym)* soinfo::gnu_lookup(SymbolName& symbol_name, const version_info* vi) const {
     // 先计算符号的HASH
  const uint32_t hash = symbol_name.gnu_hash();

  constexpr uint32_t kBloomMaskBits = sizeof(ElfW(Addr)) * 8;
  const uint32_t word_num = (hash / kBloomMaskBits) & gnu_maskwords_;
  const ElfW(Addr) bloom_word = gnu_bloom_filter_[word_num];
  const uint32_t h1 = hash % kBloomMaskBits;
  const uint32_t h2 = (hash >> gnu_shift2_) % kBloomMaskBits;

  LD_DEBUG(lookup, "SEARCH %s in %s@%p (gnu)",
           symbol_name.get_name(), get_realpath(), reinterpret_cast<void*>(base));

  // test against bloom filter
  if ((1 & (bloom_word >> h1) & (bloom_word >> h2)) == 0) {
    return nullptr;
  }

  // 先bloom筛选，加速
  // bloom test says "probably yes"...
  uint32_t n = gnu_bucket_[hash % gnu_nbucket_];

  if (n == 0) {
    return nullptr;
  }

  const ElfW(Versym) verneed = find_verdef_version_index(this, vi);
  const ElfW(Versym)* versym = get_versym_table();

  do {
    ElfW(Sym)* s = symtab_ + n;
    // 计算出桶
    if (((gnu_chain_[n] ^ hash) >> 1) == 0 &&
        check_symbol_version(versym, n, verneed) &&
        strcmp(get_string(s->st_name), symbol_name.get_name()) == 0 &&
        is_symbol_global_and_defined(this, s)) {
      return symtab_ + n;
    }
    // 遍历链表
  } while ((gnu_chain_[n++] & 1) == 0);

  return nullptr;
}

// 计算HASH, HASH算法如下：
uint32_t SymbolName::gnu_hash() {
  if (!has_gnu_hash_) {
    gnu_hash_ = calculate_gnu_hash(name_).first;
    has_gnu_hash_ = true;
  }

  return gnu_hash_;
}

static inline std::pair<uint32_t, uint32_t> calculate_gnu_hash(const char* name) {
#if USE_GNU_HASH_NEON
  return calculate_gnu_hash_neon(name);
#else
  return calculate_gnu_hash_simple(name);
#endif
}
__attribute__((unused))
static std::pair<uint32_t, uint32_t> calculate_gnu_hash_simple(const char* name) {
  uint32_t h = 5381;
  const uint8_t* name_bytes = reinterpret_cast<const uint8_t*>(name);
  #pragma unroll 8
  while (*name_bytes != 0) {
    h += (h << 5) + *name_bytes++; // h*33 + c = h + h * 32 + c = h + h << 5 + c
  }
  return { h, reinterpret_cast<const char*>(name_bytes) - name };
}

```

需要注意的是，只有 .dynsym 有hash表， .symtab 是没有hash表只能遍历查找。

# 重定位
前文讲到调用外部函数时，会获取GOT表槽中的值作为地址然后跳转过去，而这个地址在编译时无法确定，所以运行时需要由 dynamic linker 把它设置成真正的函数地址。给 GOT 表设置真实地址的这个过程就叫重定位。

## 重定位信息

```c++
typedef struct
{
  Elf64_Addr	r_offset;		/* Address */
  Elf64_Xword	r_info;			/* Relocation type and symbol index */
} Elf64_Rel;

typedef struct
{
  Elf64_Addr	r_offset;		/* Address */
  Elf64_Xword	r_info;			/* Relocation type and symbol index */
  Elf64_Sxword	r_addend;		/* Addend */
} Elf64_Rela;
```

**r_offset**
指向需要执行重定位操作的位置。比如 GOT 表重定位的情况下，这个值就是需要被重定位的函数所对应的 GOT 表 Slot 的相对地址。

- 对于 ET_REL 类型的二进制文件，此值表示节（section）内的偏移量，即需要进行重定位的节内位置。

- 对于 ET_EXEC 类型的二进制文件，此值表示受重定位影响的虚拟地址。

**r_info**
同时提供了符号表索引（指明此次重定位所依据的符号）以及需要应用的重定位类型。
```c
#define ELF64_R_SYM(i) ((i) >> 32)
#define ELF64_R_TYPE(i) ((i) & 0xffffffff)
```
info中包含了类型、符号信息。其中符号就是上文提到的.dynsym表中的符号的索引。
重定位的类型有很多，arm64常见的有：

- R_AARCH64_JUMP_SLOT
- R_AARCH64_GLOB_DAT
- R_AARCH64_ABS64

不同类型的重定位信息存储在不同的重定位表中。

**r_addend**
指定一个常量加数，用于计算写入可重定位字段的最终值。

## 重定位表
可以通过 `readelf -S libanative.so ` 查看重定位表的信息。

```sh
➜  arm64-v8a readelf -S libanative.so
There are 34 section headers, starting at offset 0x1cf4d8:

Section Headers:
  [Nr] Name              Type             Address           Offset
       Size              EntSize          Flags  Link  Info  Align
  ...   
  [ 8] .rela.dyn         RELA             0000000000009550  00009550
       0000000000008838  0000000000000018   A       3     0     8
  [ 9] .rela.plt         RELA             0000000000011d88  00011d88
       0000000000000b70  0000000000000018  AI       3    21     8
  ...
  [16] .data.rel.ro      PROGBITS         0000000000043c50  00042c50
       00000000000030e0  0000000000000000  WA       0     0     8
  [19] .dynamic          DYNAMIC          0000000000046d48  00045d48
       00000000000001d0  0000000000000010  WA       7     0     8
  ...
```
其中.rela.plt 存放函数跳转相关的R_AARCH64_JUMP_SLOT类型的重定位信息。.rela.dyn存放非函数跳转相关的其他类型重定位信息。
可以通过`readelf -rW libanative.so ` 工具重新打印重定位表。

```sh
➜  arm64-v8a readelf -rW libanative.so

Relocation section '.rela.dyn' at offset 0x9550 contains 1453 entries:
    Offset             Info             Type               Symbol's Value  Symbol's Name + Addend
0000000000043c50  0000000000000403 R_AARCH64_RELATIVE                        43c50
0000000000043c60  0000000000000403 R_AARCH64_RELATIVE                        43cc0
0000000000043c68  0000000000000403 R_AARCH64_RELATIVE                        2ab48
0000000000043c70  0000000000000403 R_AARCH64_RELATIVE                        2ab54
...
0000000000048458  0000000000000403 R_AARCH64_RELATIVE                        48f20
0000000000046fa0  0000002700000401 R_AARCH64_GLOB_DAT     0000000000000000 __sF@LIBC + 0
0000000000046aa8  0000004500000101 R_AARCH64_ABS64        0000000000046ac8 _ZTISt12length_error + 0
0000000000046f18  0000004500000401 R_AARCH64_GLOB_DAT     0000000000046ac8 _ZTISt12length_error + 0
0000000000046088  0000004600000101 R_AARCH64_ABS64        00000000000163b2 _ZTSs + 0
00000000000460d8  0000004900000101 R_AARCH64_ABS64        00000000000163bb _ZTSt + 0
0000000000046598  0000004a00000101 R_AARCH64_ABS64        000000000001644b _ZTSPDs + 0
0000000000047010  0000004b00000401 R_AARCH64_GLOB_DAT     0000000000046bf8 _ZTVSt8bad_cast
...
Relocation section '.rela.plt' at offset 0x11d88 contains 122 entries:
    Offset             Info             Type               Symbol's Value  Symbol's Name + Addend
0000000000047038  0000000100000402 R_AARCH64_JUMP_SLOT    0000000000000000 __cxa_finalize@LIBC + 0
0000000000047040  0000000200000402 R_AARCH64_JUMP_SLOT    0000000000000000 __cxa_atexit@LIBC + 0
0000000000047048  0000000300000402 R_AARCH64_JUMP_SLOT    0000000000000000 __register_atfork@LIBC + 0
0000000000047050  0000021400000402 R_AARCH64_JUMP_SLOT    000000000001dc50 SayHello + 0
0000000000047058  0000000400000402 R_AARCH64_JUMP_SLOT    0000000000000000 printf@LIBC + 0
```
上图表中：

- Offset,对应Elf64_Rela中的r_offset字段。
- Info,对应Elf64_Rela中的r_info字段。
- Type,对应r_info中的重定位类型信息。
- Symbol's Value，对应 r_info 中算出的符号地址信息。
- Symbol's Name + Addend，对应r_info中查找符号表的符号名信息。
通过上面的打印不难发现：除了外部符号（Symbol's Value 等于 0）之外，很多内部符号也需要重定位。

## 重定位过程
### R_AARCH64_JUMP_SLOT

```c++
// bionic linker_info.h
...

struct soinfo {
 public:
  soinfo(android_namespace_t* ns, const char* name, const struct stat* file_stat,
         off64_t file_offset, int rtld_flags);
  ~soinfo();
 soinfo* next;
 private:
  bool relocate(const SymbolLookupList& lookup_list);
}  

bool soinfo::relocate(const SymbolLookupList& lookup_list) {
...
    if (!packed_relocate<RelocMode::Typical>(relocator, sleb128_decoder(packed_relocs, packed_relocs_size))) {
      return false;
    }
...
}  

template <RelocMode OptMode, typename ...Args>
static bool packed_relocate(Relocator& relocator, Args ...args) {
  return needs_slow_relocate_loop(relocator) ?
      packed_relocate_impl<RelocMode::General>(relocator, args...) :
      packed_relocate_impl<OptMode>(relocator, args...);
}

template <RelocMode Mode>
__attribute__((noinline))
static bool packed_relocate_impl(Relocator& relocator, sleb128_decoder decoder) {
  return for_all_packed_relocs(decoder, [&](const rel_t& reloc) {
    return process_relocation<Mode>(relocator, reloc);
  });
}

template <RelocMode Mode>
__attribute__((always_inline))
static inline bool process_relocation(Relocator& relocator, const rel_t& reloc) {
  return Mode == RelocMode::General ?
      process_relocation_general(relocator, reloc) :
      process_relocation_impl<Mode>(relocator, reloc);
}

__attribute__((noinline))
static bool process_relocation_general(Relocator& relocator, const rel_t& reloc) {
  return process_relocation_impl<RelocMode::General>(relocator, reloc);
}

#if defined (__aarch64__)
....
#define R_GENERIC_JUMP_SLOT     R_AARCH64_JUMP_SLOT
#endif 

template <RelocMode Mode>
__attribute__((always_inline))
static bool process_relocation_impl(Relocator& relocator, const rel_t& reloc) {
  constexpr bool IsGeneral = Mode == RelocMode::General;
  // 计算出 r_offse的真实虚拟地址 = 基地址（load_bias) +  r_offset
    void* const rel_target = reinterpret_cast<void*>(
      relocator.si->apply_memtag_if_mte_globals(reloc.r_offset + relocator.si->load_bias));
  // 存放该符号，对应的地址    
   ElfW(Addr) sym_addr = 0;   
   ... 
    if (r_sym == 0) {
      // Do nothing.
    } else {
      if (!lookup_symbol<IsGeneral>(relocator, r_sym, sym_name, &found_in, &sym)) return false;
      if (sym != nullptr) {
        const bool should_protect_segments = handle_text_relocs &&
                                             found_in == relocator.si &&
                                             ELF_ST_TYPE(sym->st_info) == STT_GNU_IFUNC;
        if (should_protect_segments && !protect_segments()) return false;
        // 寻找到与符号对应的外部函数地址
        sym_addr = found_in->resolve_symbol_address(sym);
     }
  ...
    if constexpr (IsGeneral || Mode == RelocMode::JumpTable) {
    // 这里R_GENERIC_JUMP_SLOT在arm64平台就是R_AARCH64_JUMP_SLOT
    if (r_type == R_GENERIC_JUMP_SLOT) {
      count_relocation_if<IsGeneral>(kRelocAbsolute);
      // 将寻找到的函数地址，赋值给符号信息中r_offset对应的地址
      const ElfW(Addr) result = sym_addr + get_addend  _norel();
      LD_DEBUG(reloc && IsGeneral, "RELO JMP_SLOT %16p <- %16p %s",
               rel_target, reinterpret_cast<void*>(result), sym_name);
      *static_cast<ElfW(Addr)*>(rel_target) = result;
      return true;
    }
  }
  ...
}

```

### R_AARCH64_GLOB_DAT
这类是全局变量的地址。
```c++
// linker_relocate.cpp 

#define R_GENERIC_GLOB_DAT      R_AARCH64_GLOB_DAT

template <RelocMode Mode>
__attribute__((always_inline))
static bool process_relocation_impl(Relocator& relocator, const rel_t& reloc) {
  constexpr bool IsGeneral = Mode == RelocMode::General;

  void* const rel_target = reinterpret_cast<void*>(
      relocator.si->apply_memtag_if_mte_globals(reloc.r_offset + relocator.si->load_bias));
  const uint32_t r_type = ELFW(R_TYPE)(reloc.r_info);
  const uint32_t r_sym = ELFW(R_SYM)(reloc.r_info);

  soinfo* found_in = nullptr;
  const ElfW(Sym)* sym = nullptr;
  const char* sym_name = nullptr;
  ElfW(Addr) sym_addr = 0;

  ...

   if (r_type == R_GENERIC_ABSOLUTE) {
      count_relocation_if<IsGeneral>(kRelocAbsolute);
      if (found_in) sym_addr = found_in->apply_memtag_if_mte_globals(sym_addr);
      const ElfW(Addr) result = sym_addr + get_addend_rel();
      LD_DEBUG(reloc && IsGeneral, "RELO ABSOLUTE %16p <- %16p %s",
               rel_target, reinterpret_cast<void*>(result), sym_name);
      *static_cast<ElfW(Addr)*>(rel_target) = result;
      return true;
    } else if (r_type == R_GENERIC_GLOB_DAT) {
      
      count_relocation_if<IsGeneral>(kRelocAbsolute);
      if (found_in) sym_addr = found_in->apply_memtag_if_mte_globals(sym_addr);
      // 将寻找到的地址，赋值给reloc.r_offset对应的虚拟地址
      const ElfW(Addr) result = sym_addr + get_addend_norel();
      LD_DEBUG(reloc && IsGeneral, "RELO GLOB_DAT %16p <- %16p %s",
               rel_target, reinterpret_cast<void*>(result), sym_name);
      *static_cast<ElfW(Addr)*>(rel_target) = result;
      return true;
    } else if (r_type == R_GENERIC_RELATIVE) {

}

```

### R_AARCH64_RELATIVE
基址修正，不依赖外部符号（不需要符号解析）。计算方式：B + A。

### R_AARCH64_ABS64
64 位绝对地址重定位，需要符号解析，常见于需要存放全局变量或函数真实指针的场景。计算方式：B + S。

# Dynamic段

Phdr 中的 LOAD 和 GNU_RELRO 只负责动态库的地址映射；而 Section Header 中的信息主要都存入了 dynamic 段，它包含了 linker 需要的大部分信息。

```sh
➜  arm64-v8a readelf -l libanative.so

Elf file type is DYN (Shared object file)
Entry point 0x0
There are 9 program headers, starting at offset 64

Program Headers:
  Type           Offset             VirtAddr           PhysAddr
                 FileSiz            MemSiz              Flags  Align
  PHDR           0x0000000000000040 0x0000000000000040 0x0000000000000040
                 0x00000000000001f8 0x00000000000001f8  R      0x8
  LOAD           0x0000000000000000 0x0000000000000000 0x0000000000000000
                 0x0000000000042c50 0x0000000000042c50  R E    0x1000
  LOAD           0x0000000000042c50 0x0000000000043c50 0x0000000000043c50
                 0x00000000000037b8 0x00000000000037b8  RW     0x1000
  LOAD           0x0000000000046408 0x0000000000048408 0x0000000000048408
                 0x0000000000000058 0x0000000000000b18  RW     0x1000
  DYNAMIC        0x0000000000045d48 0x0000000000046d48 0x0000000000046d48
                 0x00000000000001d0 0x00000000000001d0  RW     0x8
  GNU_RELRO      0x0000000000042c50 0x0000000000043c50 0x0000000000043c50
                 0x00000000000037b8 0x00000000000043b0  R      0x1
  GNU_EH_FRAME   0x0000000000016b0c 0x0000000000016b0c 0x0000000000016b0c
                 0x0000000000001534 0x0000000000001534  R      0x4
  GNU_STACK      0x0000000000000000 0x0000000000000000 0x0000000000000000
                 0x0000000000000000 0x0000000000000000  RW     0x0
  NOTE           0x0000000000000238 0x0000000000000238 0x0000000000000238
                 0x00000000000000bc 0x00000000000000bc  R      0x4

 Section to Segment mapping:
  Segment Sections...
   00
   01     .note.android.ident .note.gnu.build-id .dynsym .gnu.version .gnu.version_r .gnu.hash .dynstr .rela.dyn .rela.plt .gcc_except_table .rodata .eh_frame_hdr .eh_frame .text .plt
   02     .data.rel.ro .fini_array .init_array .dynamic .got .got.plt
   03     .data .bss
   04     .dynamic
   05     .data.rel.ro .fini_array .init_array .dynamic .got .got.plt
   06     .eh_frame_hdr
   07
   08     .note.android.ident .note.gnu.build-id
```
.dynamic也是一个表，每个表项的结构为：

```c++
typedef struct
{
  Elf64_Sxword	d_tag;			/* Dynamic entry type */
  union
    {
      Elf64_Xword d_val;		/* Integer value */
      Elf64_Addr d_ptr;			/* Address value */
    } d_un;
} Elf64_Dyn;
```

**d_tag**

- DT_NEEDED,依赖的共享库名（索引到字符串表）
- DT_SYMTAB,指向符号表
- DT_HASH,符号哈希表，用于快速符号查找
- DT_STRTAB,指向字符串表，用于存储库名、符号名
- DT_PLTGOT,PLT/GOT 表地址
- DT_SONAME，当前动态库名称的索引（相对 .dynstr 的偏移）
- DT_SYMENT，.dynsym 表项大小
- DT_STRSZ，.dynstr 表的字节数大小
- DT_INIT_ARRAY，.init_array 表的起始地址
- DT_INIT_ARRAYSZ，.init_array 表的字节数大小

**d_val**
保存一个整数值，其含义视具体情况而定，例如可以表示单个重定位条目的大小等。
**d_ptr**
保存一个虚拟内存地址，可指向链接器所需的各种位置；一个典型示例是，当 d_tag 为 DT_SYMTAB 时，它指向符号表的地址。

执行 `readelf -d libanative.so`：
```sh
➜  arm64-v8a readelf -d libanative.so

Dynamic section at offset 0x45d48 contains 29 entries:
  Tag        Type                         Name/Value
 0x0000000000000001 (NEEDED)             Shared library: [libandroid.so]
 0x0000000000000001 (NEEDED)             Shared library: [liblog.so]
 0x0000000000000001 (NEEDED)             Shared library: [libm.so]
 0x0000000000000001 (NEEDED)             Shared library: [libdl.so]
 0x0000000000000001 (NEEDED)             Shared library: [libc.so]
 0x000000000000000e (SONAME)             Library soname: [libanative.so]
 0x000000000000001e (FLAGS)              BIND_NOW
 0x000000006ffffffb (FLAGS_1)            Flags: NOW
 0x0000000000000007 (RELA)               0x9550
 0x0000000000000008 (RELASZ)             34872 (bytes)
 0x0000000000000009 (RELAENT)            24 (bytes)
 0x000000006ffffff9 (RELACOUNT)          989
 0x0000000000000017 (JMPREL)             0x11d88
 0x0000000000000002 (PLTRELSZ)           2928 (bytes)
 0x0000000000000003 (PLTGOT)             0x47020
 0x0000000000000014 (PLTREL)             RELA
 0x0000000000000006 (SYMTAB)             0x2f8
 0x000000000000000b (SYMENT)             24 (bytes)
 0x0000000000000005 (STRTAB)             0x4d04
 0x000000000000000a (STRSZ)              18506 (bytes)
 0x000000006ffffef5 (GNU_HASH)           0x3ed8
 0x0000000000000019 (INIT_ARRAY)         0x46d40
 0x000000000000001b (INIT_ARRAYSZ)       8 (bytes)
 0x000000000000001a (FINI_ARRAY)         0x46d30
 0x000000000000001c (FINI_ARRAYSZ)       16 (bytes)
 0x000000006ffffff0 (VERSYM)             0x3a00
 0x000000006ffffffe (VERNEED)            0x3e98
 0x000000006fffffff (VERNEEDNUM)         2
 0x0000000000000000 (NULL)               0x0
```
可见 .dynamic 和 Section Header 类似，指向的是参与动态链接的那些 Section。

# 参考
https://docs.oracle.com/cd/E23824_01/html/819-0690/chapter6-48031.html#scrolltoc
