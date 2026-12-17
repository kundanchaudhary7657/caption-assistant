using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;

// Chrome native messaging uses little-endian length-prefixed UTF-8.
class Bridge {
  static int Main(string[] args) {
    if (args.Length == 0) return 1;
    bool init = args[0] == "--desktop";
    if (!init && args[0] != "chrome-extension://kgocjhdkpeicllmgmllkimofgcbohofa/") return 2;
    string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "connection.bin");
    try {
      if (!init) {
        var input = new BinaryReader(Console.OpenStandardInput());
        int n = input.ReadInt32();
        if (n < 1 || n > 128 || Encoding.UTF8.GetString(input.ReadBytes(n)) != "{\"kind\":\"connect\"}") return 3;
      }
      if (init && !File.Exists(path)) {
        byte[] secret = new byte[32];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(secret);
        File.WriteAllBytes(path, ProtectedData.Protect(secret, null, DataProtectionScope.CurrentUser));
      }
      var key = Convert.ToBase64String(ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser));
      if (init) Console.Write(key);
      else using (var output = new BinaryWriter(Console.OpenStandardOutput())) {
        var bytes = Encoding.UTF8.GetBytes("{\"key\":\"" + key + "\"}");
        output.Write(bytes.Length);
        output.Write(bytes);
      }
      return 0;
    } catch { return 4; }
  }
}
