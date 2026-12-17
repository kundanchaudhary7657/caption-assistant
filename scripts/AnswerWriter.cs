using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Diagnostics;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Runtime.InteropServices;

class AnswerWriter {
    const string EditorId = "QApplication.AnswerPopout.root.RichDocEdit";
    AutomationElement window, editor;
    TextPattern text;
    ValuePattern value;
    IntPtr handle;
    string expected, answer = "", response;
    int anchor;
    string checkpoint;
    bool interruptFixture;
    static string Fingerprint(string document,int start) {
        using(var hash=System.Security.Cryptography.SHA256.Create())
            return start+"|"+Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(start+"|"+document)));
    }
    void SaveConfirmed(string document) {
        if(checkpoint==null || document.Length<=anchor)return;
        try {
            File.WriteAllText(checkpoint,Fingerprint(document,anchor));
        } catch(IOException){Console.Error.WriteLine("helper.checkpoint_failed");}
          catch(UnauthorizedAccessException){Console.Error.WriteLine("helper.checkpoint_failed");}
    }
    void Recover(string current) {
        if(checkpoint==null || response!=null || current.Length==0 || !File.Exists(checkpoint))return;
        var saved=File.ReadAllText(checkpoint);
        int start;
        if(!int.TryParse(saved.Split('|')[0],out start)||start<0||start>=current.Length||saved!=Fingerprint(current,start))return;
        anchor=start; expected=current; answer=current.Substring(start); response="restored";
        Console.Error.WriteLine("helper.restored");
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);

    static void Check(bool condition,string reason) {
        if (!condition) throw new InvalidOperationException(reason);
    }
    static PropertyCondition Is(AutomationProperty p,object v){return new PropertyCondition(p,v);}
    static AutomationElement[] All(AutomationElement parent, TreeScope scope, Condition c) {
        return parent.FindAll(scope,c).Cast<AutomationElement>().ToArray();
    }
    static string Normal(string s){return s.Replace("\r\n","\n").Replace('\r','\n').Replace('\u2029','\n').Replace('\u2028','\n');}
    string Read(){return Normal(value.Current.Value);}
    void Locate(bool open) {
        var apps=Process.GetProcessesByName("SwiftBridge Mentor");
        Check(apps.Length>0,"Start SwiftBridge Mentor");
        var filters=apps.Select(p=>(Condition)Is(AutomationElement.ProcessIdProperty,p.Id)).ToArray();
        Condition pid=filters.Length==1?filters[0]:new OrCondition(filters);
        var roots=All(AutomationElement.RootElement,TreeScope.Children,pid);
        var docs=roots.Where(w=>w.Current.ClassName=="AnswerPopout" && !w.Current.IsOffscreen).ToArray();
        if(docs.Length==0 && open && apps.Length==1 && !roots.Any(w=>w.Current.ClassName=="AnswerPopout")) {
            var main=roots.SingleOrDefault(w=>w.Current.ClassName=="MentorWindow");
            Check(main!=null,"SwiftBridge window unavailable");
            var buttons=All(main,TreeScope.Descendants,Is(AutomationElement.ControlTypeProperty,ControlType.Button))
                .Where(b=>b.Current.AutomationId=="QApplication.MentorWindow.QWidget.header.QPushButton" &&
                b.Current.Name.EndsWith("Answer document",StringComparison.OrdinalIgnoreCase)).ToArray();
            Check(buttons.Length==1,"Answer Document button unavailable");
            ((InvokePattern)buttons[0].GetCurrentPattern(InvokePattern.Pattern)).Invoke();
            for(int i=0;i<25&&docs.Length==0;i++){
                Thread.Sleep(60);
                docs=All(AutomationElement.RootElement,TreeScope.Children,new AndCondition(pid,Is(AutomationElement.ClassNameProperty,"AnswerPopout")));
            }
        }
        Check(docs.Length==1,"Expected one Answer Document window");
        window=docs[0];
        handle=new IntPtr(window.Current.NativeWindowHandle);
        var controls=All(window,TreeScope.Descendants,Is(AutomationElement.AutomationIdProperty,EditorId));
        Check(controls.Length==1,"Answer Document editor not unique");
        editor=controls[0];
        Check(editor.Current.ClassName=="RichDocEdit" && editor.Current.ControlType==ControlType.Edit &&
              editor.Current.ProcessId==window.Current.ProcessId && !editor.Current.IsOffscreen,"Unexpected editor type");
        text=(TextPattern)editor.GetCurrentPattern(TextPattern.Pattern);
        value=(ValuePattern)editor.GetCurrentPattern(ValuePattern.Pattern);
        Check(!value.Current.IsReadOnly && editor.Current.IsEnabled && editor.Current.IsKeyboardFocusable,"Answer Document is read-only");
    }
    string CurrentDocument(bool open) {
        // Re-resolve the unique visible SwiftBridge editor before each write.
        // Retry only discovery, never a partially applied keystroke sequence.
        for(int attempt=0;;attempt++){
            try {
                Locate(open && attempt==0);
                return Read();
            } catch(Exception e) {
                if(attempt>=12 || !(e is InvalidOperationException || e is ElementNotAvailableException || e is COMException)) throw;
                Thread.Sleep(100);
            }
        }
    }
    bool CorrectFocus() {
        var focus=AutomationElement.FocusedElement;
        return GetForegroundWindow()==handle && focus!=null && Automation.Compare(focus,editor);
    }
    static bool Modifiers() {
        return new[]{16,17,18,91,92}.Any(k=>GetAsyncKeyState(k)<0);
    }
    bool Selected(int start,int end) {
        var ranges=text.GetSelection();
        if(ranges.Length!=1)return false;
        var before=text.DocumentRange;
        before.MoveEndpointByRange(TextPatternRangeEndpoint.End,ranges[0],TextPatternRangeEndpoint.Start);
        return Normal(before.GetText(-1))==expected.Substring(0,start) &&
               Normal(ranges[0].GetText(-1))==expected.Substring(start,end-start);
    }
    void Select(int start,int end) {
        if(Selected(start,end))return;
        var r=text.DocumentRange;
        Check(Normal(r.GetText(-1))==expected,"UI Automation text offsets unavailable");
        r.MoveEndpointByRange(TextPatternRangeEndpoint.Start,r,TextPatternRangeEndpoint.End);
        if(start<expected.Length)r.MoveEndpointByUnit(TextPatternRangeEndpoint.Start,TextUnit.Character,start-expected.Length);
        if(end<expected.Length)r.MoveEndpointByUnit(TextPatternRangeEndpoint.End,TextUnit.Character,end-expected.Length);
        r.Select();
        Check(Selected(start,end),"Could not verify exact selection");
    }
    void Key(int key){
        IntPtr result;
        Check(SendMessageTimeout(handle,256,new IntPtr(key),new IntPtr(1),2,300,out result)!=IntPtr.Zero,"Key timed out");
        SendMessageTimeout(handle,257,new IntPtr(key),new IntPtr(1),2,300,out result);
    }
    int Type(string input,int sent) {
        // Messages are addressed only to the validated Qt window, never broadcast.
        for(;sent<input.Length;sent++){
            if(interruptFixture && sent==2){interruptFixture=false;return sent;}
            if(GetForegroundWindow()!=handle || Modifiers())return sent;
            char ch=input[sent];

            IntPtr result;
            Check(SendMessageTimeout(handle,0x102,new IntPtr(ch=='\n'?0x2029:ch),new IntPtr(1),2,300,out result)!=IntPtr.Zero,"Input timed out");
        }
        return sent;
    }
    void Patch(string id,int offset,int removed,string addition,bool fixture) {
        var old=GetForegroundWindow();
        AutomationElement prior=null;
        if(old!=IntPtr.Zero && old!=handle)try {prior=AutomationElement.FocusedElement;}catch{}
        try {
            string prefix="";
            var previousHandle=handle;
            var previousEditor=editor;
            var current=CurrentDocument(!fixture);
            bool changed=previousHandle!=handle;
            if(!changed && previousEditor!=null){
                try {changed=!Automation.Compare(previousEditor,editor);}
                catch(ElementNotAvailableException){changed=true;}
            }
            Recover(current);
            if(response!=id){
                Check(offset==0 && removed==0,"Unknown answer offset");
                Console.Error.WriteLine("helper.located");
                // Replace only the exact range confirmed for the preceding request.
                // Keep the old answer visible until a nonempty first chunk arrives.
                Check(addition.Length>0,"Missing first answer chunk");
                if(response!=null && current.Length>0){
                    if(current==answer){expected=current;anchor=0;}
                    Check(current==expected && current.Substring(anchor)==answer,"Document changed outside sync");
                    removed=answer.Length;
                    Console.Error.WriteLine("helper.replace_previous");
                } else {
                expected=current;
                if(fixture)Check(expected.Length==0,"Fixture requires an empty document");
                prefix=expected.Length==0||expected.EndsWith("\n")?"":"\n";
                anchor=expected.Length+prefix.Length;
                answer="";
                }
                response=id;
            } else if(changed) {
                Console.Error.WriteLine("helper.relocated");
                if(current.Length==0){
                    // A recreated empty editor needs the confirmed prefix once.
                    Check(offset>=0 && removed>=0 && offset<=answer.Length-removed,"Invalid answer range");
                    addition=answer.Remove(offset,removed).Insert(offset,addition);
                    expected=answer=""; anchor=offset=removed=0;
                } else if(current==answer){expected=current;anchor=0;}
                else Check(current==expected,"Document changed outside sync");
            }
            Check(IsWindow(handle)&&!editor.Current.IsOffscreen&&editor.Current.IsEnabled&&!value.Current.IsReadOnly,"Answer Document unavailable");
            Check(offset>=0 && removed>=0 && offset+removed<=answer.Length,"Invalid answer range");
            Check(Read()==expected,"Document changed outside sync");
            int start=anchor+offset-prefix.Length,end=start+removed;
            string insert=prefix+addition;
            string next=expected.Remove(start,removed).Insert(start,insert);
            Check(next.Length>0||fixture,"Empty edit rejected");
            Check(insert.Length>0||removed>0,"Empty edit rejected");
            int sent=0;
            for(int attempt=0;;attempt++){
                Check(attempt<16,"Cannot verify Answer Document focus");
                if(attempt>0)Thread.Sleep(120);
                if(Modifiers())continue;
                if(!CorrectFocus()){
                    SetForegroundWindow(handle);
                    editor.SetFocus();
                    for(int i=0;i<10&&!CorrectFocus();i++)Thread.Sleep(15);
                }
                if(!CorrectFocus() || Modifiers())continue;
                Check(Read()==expected,"Document changed outside sync");
                Select(start+sent,sent==0?end:start+sent);
                Check(Read()==expected && Selected(start+sent,sent==0?end:start+sent),"Target changed before input");
                if(!CorrectFocus() || Modifiers())continue;
                if(insert.Length==0){Key(46);break;}
                int before=sent;
                sent=Type(insert,sent);
                if(sent==insert.Length)break;
                // Resume only after exact readback of our partial edit, including surrounding text.
                if(sent>before){
                    string partial=next.Remove(start+sent,insert.Length-sent);
                    Check(Read()==partial,"Document changed outside sync");
                    expected=partial;
                    SaveConfirmed(partial);
                }
                Console.Error.WriteLine("helper.retry_focus");
            }
            for(int i=0;i<15&&Read()!=next;i++)Thread.Sleep(10);
            Check(Read()==next,"Write not confirmed; sync paused");
            answer=answer.Remove(offset,removed).Insert(offset,addition);
            expected=next; SaveConfirmed(next); Console.Error.WriteLine("helper.confirmed");
        } finally {
            if(old!=handle && GetForegroundWindow()==handle && IsWindow(old)){
                SetForegroundWindow(old);
                if(prior!=null && GetForegroundWindow()==handle)try{prior.SetFocus();}catch{}
            }
        }
    }
    [MTAThread]
    static int Main(string[] args) {
        var writer=new AnswerWriter();
        // Initialize UIA while ChatGPT starts generating, without touching the editor.
        try { GC.KeepAlive(AutomationElement.RootElement); } catch {}
        bool fixture=args.Length>=1 && args[0]=="--empty-fixture";
        if(args.Length>(fixture?1:0))writer.checkpoint=args[fixture?1:0];
        string line;
        while((line=Console.ReadLine())!=null){
            try{
                if(fixture && line=="INTERRUPT"){writer.interruptFixture=true;continue;}
                if(fixture && line=="RELOCATE"){writer.handle=IntPtr.Zero;continue;}
                var fields=line.Split('|');
                string addition=Encoding.UTF8.GetString(Convert.FromBase64String(fields[3]));
                Check(!addition.Any(c=>char.IsControl(c)&&c!='\n'),"Unsupported control character");
                Console.Error.WriteLine("helper.received");writer.Patch(fields[0],int.Parse(fields[1]),int.Parse(fields[2]),addition,fixture);
                Console.WriteLine("OK");
            }catch(InvalidOperationException e){Console.WriteLine("ERROR "+e.Message.Split('\n')[0]);return 1;}
            catch(Exception e){Console.WriteLine("ERROR UI Automation "+e.GetType().Name);return 1;}
        }
        return 0;
    }
}
