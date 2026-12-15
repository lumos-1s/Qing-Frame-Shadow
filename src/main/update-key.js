// 更新清单验签公钥（Ed25519 / SPKI PEM）。
//
// 安全模型：
//   - 私钥只保存在发布者本机（默认 ~/.qingframe/update-signing-key.pem）或 CI secret，绝不进仓库；
//   - 公钥硬编码在应用内，随安装包分发；
//   - 应用从 GitHub / 镜像 / 对象存储等任意地址拿到 update-manifest.json 后，先用这把公钥验签，
//     签名对不上就整份丢弃。渠道只能拒绝服务，不能伪造版本号或 sha512。
//
// 更换密钥：用旧私钥签一份带新公钥的过渡版本，或让用户手动安装一次新版后再换。
'use strict';

const UPDATE_PUBLIC_KEY_PEM = [
    '-----BEGIN PUBLIC KEY-----',
    'MCowBQYDK2VwAyEAF3Q2UPYjZWUnCclLp0ilZum7du7KjGDfkHlf9vnDsys=',
    '-----END PUBLIC KEY-----'
].join('\n');

module.exports = { UPDATE_PUBLIC_KEY_PEM };
