// layout-e2e.mjs의 가짜 VS Code · Discord. 받은 인자, 작업 폴더, 환경변수 이름(값은 JAVA_HOME만)을
// 실행 파일 옆 launched.jsonl에 한 줄씩 적고 끝난다. 창을 띄우지 않는다(/target:winexe).
using System;
using System.Collections;
using System.IO;
using System.Text;

class ArgDump
{
    static string Q(string s)
    {
        var b = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '\\') b.Append("\\\\");
            else if (c == '"') b.Append("\\\"");
            else if (c < 32) b.AppendFormat("\\u{0:x4}", (int)c);
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }

    static void Main(string[] args)
    {
        var sb = new StringBuilder("{\"args\":[");
        for (int i = 0; i < args.Length; i++) { if (i > 0) sb.Append(','); sb.Append(Q(args[i])); }
        sb.Append("],\"cwd\":").Append(Q(Environment.CurrentDirectory)).Append(",\"names\":[");
        bool first = true;
        foreach (DictionaryEntry e in Environment.GetEnvironmentVariables())
        {
            if (!first) sb.Append(',');
            first = false;
            sb.Append(Q((string)e.Key));
        }
        sb.Append("],\"javaHome\":").Append(Q(Environment.GetEnvironmentVariable("JAVA_HOME") ?? "")).Append('}');
        File.AppendAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "launched.jsonl"), sb.ToString() + "\n", new UTF8Encoding(false));
    }
}
