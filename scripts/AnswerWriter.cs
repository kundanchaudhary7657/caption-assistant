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
    int owner;
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    bool SameWindow(){
        int pid;
        return handle!=IntPtr.Zero && GetWindowThreadProcessId(handle,out pid)!=0 && pid==owner;
    }
    bool InputBusy(){return Modifiers() || (GetForegroundWindow()==handle && Typing());}
    string expected, answer = "", response;
    int anchor;
    string checkpoint;
    bool interruptFixture;
    static string Fingerprint(string document,int start) {
        using(var hash=System.Security.Cryptography.SHA256.Create())
            return start+"|"+Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(start+"|"+document)));
    }
    // Store only a fingerprint and range metadata; never persist answer text.
    static string Digest(string s){return Fingerprint(s,0).Substring(2);}
    const string Uncertain="Managed region uncertain. Restore the previous answer or move notes to a safe place and empty Answer Document before retrying.";
    void SaveConfirmed(string document,int length) {
        if(checkpoint==null || length<=0)return;
        var tmp=checkpoint+".tmp";
        string region=document.Substring(anchor,length);
        File.WriteAllText(tmp,Fingerprint(document,anchor)+"|"+response+"|"+Digest(region)+"|"+length+"|v2");
        if(File.Exists(checkpoint)) File.Replace(tmp,checkpoint,null);
        else File.Move(tmp,checkpoint);
    }
    void Recover(string current) {
        if(current.Length==0 || current==expected)return;
        if(checkpoint==null || !File.Exists(checkpoint)){
            Check(response==null,Uncertain);return;
        }
        var saved=File.ReadAllText(checkpoint).Split('|');
        int start=0,length=0;
        Check(saved.Length>=2 && int.TryParse(saved[0],out start) && start>=0,Uncertain);
        bool exact=start<current.Length && saved[0]+"|"+saved[1]==Fingerprint(current,start);
        if(exact && saved.Length<=5)length=current.Length-start;
        else {
            Check(saved.Length>=5 && int.TryParse(saved[4],out length) && length>0 && length<=current.Length,Uncertain);
            if(!exact){
                // Only relocate an exact, unique, standalone answer. Never infer an end from EOF.
                start=-1;
                for(int i=0;i<=current.Length-length;i++){
                    if(i>0 && current[i-1]!='\n')continue;
                    if(i+length<current.Length && current[i+length]!='\n')continue;
                    if(Digest(current.Substring(i,length))!=saved[3])continue;
                    Check(start<0,Uncertain);start=i;
                }
            }
            Check(start>=0 && start<=current.Length-length && Digest(current.Substring(start,length))==saved[3],Uncertain);
        }
        anchor=start; expected=current; answer=current.Substring(start,length);
        response=saved.Length>=4?saved[2]:"restored";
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
    bool ConfirmReadback(string target) {
        // Qt can expose the previous value briefly after a successful WM_CHAR.
        // Poll the same editor without sending any input while waiting.
        var timer=Stopwatch.StartNew();
        do {
            if(Read()==target){
                if(timer.ElapsedMilliseconds>=10)Console.Error.WriteLine("helper.readback_delayed");
                return true;
            }
            Thread.Sleep(20);
        }while(timer.ElapsedMilliseconds<1500);
        return false;
    }
    void Locate(bool open) {
        var processes=Process.GetProcessesByName("SwiftBridge Mentor");
        int[] apps;
        try{apps=processes.Select(p=>p.Id).ToArray();}
        finally{foreach(var p in processes)p.Dispose();}
        Check(apps.Length>0,"Start SwiftBridge Mentor");
        var filters=apps.Select(id=>(Condition)Is(AutomationElement.ProcessIdProperty,id)).ToArray();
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
        owner=window.Current.ProcessId;
        Check(SameWindow(),"Answer Document unavailable");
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
        // Qt retains the focused child of an inactive window. WM_CHAR goes only
        // to this verified popout, never to the system foreground application.
        if(!SameWindow() || !editor.Current.HasKeyboardFocus || editor.Current.ProcessId!=owner)return false;
        if(GetForegroundWindow()!=handle)return true;
        var focus=AutomationElement.FocusedElement;
        return focus!=null && Automation.Compare(focus,editor);
    }
    // Do not take focus in the middle of a user's keystroke.
    static bool Typing(){
        for(int k=32;k<=90;k++) if(GetAsyncKeyState(k)<0)return true;
        return GetAsyncKeyState(8)<0 || GetAsyncKeyState(13)<0;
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
        if(start==0 && end==expected.Length){r.Select();Check(Selected(start,end),"Could not verify exact selection");return;}
        r.MoveEndpointByRange(TextPatternRangeEndpoint.Start,r,TextPatternRangeEndpoint.End);
        if(start<expected.Length)r.MoveEndpointByUnit(TextPatternRangeEndpoint.Start,TextUnit.Character,start-expected.Length);
        if(end<expected.Length)r.MoveEndpointByUnit(TextPatternRangeEndpoint.End,TextUnit.Character,end-expected.Length);
        r.Select();
        for(int i=0;i<12&&!Selected(start,end);i++)Thread.Sleep(15);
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
            if(!SameWindow() || InputBusy() || (sent%16==0 && !CorrectFocus()))return sent;
            char ch=input[sent];

            IntPtr result;
            Check(SendMessageTimeout(handle,0x102,new IntPtr(ch=='\n'?0x2029:ch),new IntPtr(1),2,300,out result)!=IntPtr.Zero,"Input timed out");
        }
        return sent;
    }
    void Patch(string id,int offset,int removed,string addition,bool fixture,bool replay) {
        var old=GetForegroundWindow();
        AutomationElement prior=null;
        bool requestedFocus=false;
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
            bool cold=response==null;
            Recover(current);
            // A killed helper may have checkpointed a partial first chunk before acknowledging it.
            if(cold && response==id && offset==0 && removed==0)replay=true;
            if(current.Length==0 && replay){response=null;expected=answer="";anchor=0;}
            if(replay && response==id) {
                // A fresh helper receives the full target. Reconcile the exact confirmed range only.
                Check(current==expected,"Document changed outside sync");
                if(addition==answer)return;
                int shared=0;
                while(shared<Math.Min(answer.Length,addition.Length)&&answer[shared]==addition[shared])shared++;
                if(shared>0&&char.IsHighSurrogate(answer[shared-1]))shared--;
                int tail=0;
                while(tail<Math.Min(answer.Length,addition.Length)-shared && answer[answer.Length-1-tail]==addition[addition.Length-1-tail])tail++;
                if(tail>0 && char.IsLowSurrogate(answer[answer.Length-tail]))tail--;
                offset=shared;removed=answer.Length-shared-tail;addition=addition.Substring(shared,addition.Length-shared-tail);
            } else if(replay && response==null && current.Length>0) {
                throw new InvalidOperationException("Document changed outside sync");
            }
            if(response!=id){
                Check(offset==0 && removed==0,"Unknown answer offset");
                Console.Error.WriteLine("helper.located");
                // Replace only the exact range confirmed for the preceding request.
                // Keep the old answer visible until a nonempty first chunk arrives.
                Check(addition.Length>0,"Missing first answer chunk");
                if(response!=null && current.Length>0){
                    Check(current==expected && current.Substring(anchor,answer.Length)==answer,Uncertain);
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
            } else if(changed || (current.Length==0 && expected.Length>0)) {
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
                if(InputBusy())continue;
                if(!CorrectFocus()){
                    if(Typing())continue;
                    if(!requestedFocus && old!=IntPtr.Zero && old!=handle)try{prior=AutomationElement.FocusedElement;}catch{}
                    requestedFocus=true;
                    SetForegroundWindow(handle);
                    editor.SetFocus();
                    for(int i=0;i<10&&!CorrectFocus();i++)Thread.Sleep(15);
                }
                if(!CorrectFocus() || InputBusy())continue;
                Check(Read()==expected,"Document changed outside sync");
                Select(start+sent,sent==0?end:start+sent);
                Check(ConfirmReadback(expected),"Document changed outside sync");
                if(!Selected(start+sent,sent==0?end:start+sent)||!CorrectFocus()||InputBusy())continue;
                if(GetForegroundWindow()!=handle)Console.Error.WriteLine("helper.background");
                if(insert.Length==0){Key(46);break;}
                int before=sent;
                sent=Type(insert,sent);
                if(sent==insert.Length)break;
                // Resume only after exact readback of our partial edit, including surrounding text.
                if(sent>before){
                    string partial=next.Remove(start+sent,insert.Length-sent);
                    Check(ConfirmReadback(partial),"Partial write not confirmed");
                    expected=partial;
                    SaveConfirmed(partial,answer.Length-removed+sent-prefix.Length);
                }
                Console.Error.WriteLine("helper.retry_focus");
            }
            Check(ConfirmReadback(next),"Write not confirmed; sync paused");
            answer=answer.Remove(offset,removed).Insert(offset,addition);
            expected=next; SaveConfirmed(next,answer.Length); Console.Error.WriteLine("helper.confirmed");
        } finally {
            if(requestedFocus && old!=handle && GetForegroundWindow()==handle && IsWindow(old)){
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
            string tag="";
            try{
                if(fixture && line=="INTERRUPT"){writer.interruptFixture=true;continue;}
                if(fixture && line=="RELOCATE"){writer.handle=IntPtr.Zero;continue;}
                var fields=line.Split('|');
                if(fields.Length==6)tag=Guid.Parse(fields[5]).ToString()+"|";
                string addition=Encoding.UTF8.GetString(Convert.FromBase64String(fields[3]));
                Check(!addition.Any(c=>char.IsControl(c)&&c!='\n'),"Unsupported control character");
                Console.Error.WriteLine("helper.received");writer.Patch(fields[0],int.Parse(fields[1]),int.Parse(fields[2]),addition,fixture,fields.Length>4 && fields[4]=="resume");
                Console.WriteLine(tag+"OK");
            }catch(InvalidOperationException e){Console.WriteLine(tag+"ERROR "+e.Message.Split('\n')[0]);return 1;}
            catch(Exception e){Console.WriteLine(tag+"ERROR UI Automation "+e.GetType().Name);return 1;}
        }
        return 0;
    }
}
