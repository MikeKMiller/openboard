using System.Runtime.InteropServices;

namespace OpenBoard.App;

/// <summary>This PC's token for the OpenBoard server, kept in Windows Credential Manager (Control Panel ›
/// Credential Manager › Windows Credentials › "OpenBoard server"), never in the settings file.</summary>
public static partial class ServerCredentials
{
    private const string Target = "OpenBoard server";
    private const int Generic = 1;
    private const int LocalMachine = 2;

    public static string? Read()
    {
        if (!CredReadW(Target, Generic, 0, out var pointer)) return null;
        try
        {
            var credential = Marshal.PtrToStructure<Credential>(pointer);
            return credential.CredentialBlobSize == 0 ? null
                : Marshal.PtrToStringUni(credential.CredentialBlob, (int)credential.CredentialBlobSize / 2);
        }
        finally
        {
            CredFree(pointer);
        }
    }

    public static bool Has => Read() is { Length: > 0 };

    public static void Write(string token)
    {
        var blob = Marshal.StringToCoTaskMemUni(token);
        try
        {
            var credential = new Credential
            {
                Type = Generic,
                TargetName = Target,
                CredentialBlobSize = (uint)(token.Length * 2),
                CredentialBlob = blob,
                Persist = LocalMachine,
                UserName = "OpenBoard",
            };
            if (!CredWriteW(ref credential, 0))
            {
                throw new InvalidOperationException($"Windows didn't save the token (error {Marshal.GetLastWin32Error()}).");
            }
        }
        finally
        {
            Marshal.ZeroFreeCoTaskMemUnicode(blob);
        }
    }

    public static void Delete() => CredDeleteW(Target, Generic, 0);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential
    {
        public uint Flags;
        public int Type;
        public string TargetName;
        public string? Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string? TargetAlias;
        public string? UserName;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWriteW(ref Credential credential, int flags);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDeleteW(string target, int type, int flags);

    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr buffer);
}
